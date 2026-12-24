import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import type { HttpReply, InjectedRequest } from '@leyyo/server';
import { vitestKit } from '@leyyo/test/vitest';
import { veloBranches, veloCities, veloPeople, type VeloPerson } from '@leyyo/test-velo';
import '../src/index.ts';

type Json = Record<string, unknown>;

/** The example of the JSON content of a request body or an answer. */
const exampleOf = (part: unknown): Json =>
  (part as { content: Record<string, { example: Json }> }).content['application/json']?.example ??
  {};

/** A customer of Velo's web shop, from the dictionary of `@leyyo/test-velo`. */
const customerOf = (id: string): VeloPerson => {
  const person = veloPeople.find((p) => p.id === id);
  assert.ok(person !== undefined && !person.isStaff, `${id} is a customer of Velo`);
  return person;
};

// Two customers of the web shop and their keys.
const ZOFIA = customerOf('zofia-wojcik');
const JURGEN = customerOf('jurgen-weissenborn');
const ZOFIA_KEY = 'zofia-key-0001';
const JURGEN_KEY = 'jurgen-key-0002';

const app = vitestKit.useTestApp({
  // The only config of the application: no environment variables, no port. The API document is
  // served only in development unless stated; vitest runs in `test`.
  config: {
    ORDERS_API_KEYS: `${ZOFIA.id}:${ZOFIA_KEY};${JURGEN.id}:${JURGEN_KEY};broken`,
    API_DOC_IS_SERVED: 'true',
  },
  // The in-memory server of the kit, under the context path of the application.
  http: { contextPath: 'playbook-orders' },
});

/** Sends a request to the application's in-memory server, below its context path. */
const send = (request: InjectedRequest): Promise<HttpReply> =>
  app().inject({ ...request, path: `/playbook-orders${request.path}` });

/** The body of a JSON answer. */
const jsonOf = (reply: HttpReply): Json => reply.body as Json;

/** The OpenAPI document the application serves. */
const docOf = async (): Promise<Json> =>
  jsonOf(await send({ method: 'GET', path: '/infra/openapi.json' }));

/** The paths of the OpenAPI document. */
const pathsOf = async (): Promise<Record<string, Record<string, Json>>> =>
  (await docOf())['paths'] as Record<string, Record<string, Json>>;

/** Where Velo's branch in a city is: the address an order of that city goes to. */
const addressIn = (city: string): Json => {
  const branch = veloBranches.find((b) => b.city === city);
  const place = veloCities.find((c) => c.id === city);
  assert.ok(branch !== undefined && place !== undefined, `Velo has a branch in ${city}`);
  return {
    street: `${branch.address.street} ${branch.address.number}`,
    city: place.name,
    country: place.country,
  };
};

/**
 * The sample body of `POST /orders` as a customer sends it: the customer's e-mail address, the
 * address of the branch in the customer's city, and the changes.
 */
const orderOf = async (customer: VeloPerson, changes: Json = {}): Promise<Json> => ({
  ...exampleOf((await pathsOf())['/playbook-orders/orders']?.['post']?.['requestBody']),
  email: customer.email,
  address: addressIn(customer.city),
  ...changes,
});

/** Places an order as a customer under an idempotency key. */
const place = (apiKey: string, key: string, body: Json): Promise<HttpReply> =>
  send({
    method: 'POST',
    path: '/orders',
    headers: { 'idempotency-key': key, 'api-key': apiKey },
    body,
  });

describe('the OpenAPI document', () => {
  test('[playbook-t113] is served with Swagger UI next to it', async () => {
    assert.equal((await docOf())['openapi'], '3.1.0');
    assert.equal((await send({ method: 'GET', path: '/infra/openapi' })).status, 200);
  });

  test('[playbook-t114] every parameter, body and answer has a sample that follows its rules', async () => {
    const paths = await pathsOf();
    const create = paths['/playbook-orders/orders']?.['post'] ?? {};
    const body = exampleOf(create['requestBody']);
    // The developer's examples: of the class and of the fields.
    assert.equal(body['note'], 'Leave it at the door');
    testMatch.same(body['tags'], ['gift', 'express']);
    // The validators' samples and the formats.
    assert.match(String(body['email']), /@example\.com$/);
    assert.equal(body['paymentToken'], '********');
    assert.equal(typeof body['refundIban'], 'string');
    // The list takes only the paging in its query (`pag`); the filters go in a body.
    const list = paths['/playbook-orders/orders']?.['get'] ?? {};
    const parameters = (list['parameters'] as Json[]).map((p) => p['name']);
    testMatch.same(parameters, testMatch.someOf(['limit', 'offset']));
    assert.ok(!parameters.includes('status'));
    const filter = paths['/playbook-orders/orders/filter']?.['post'] ?? {};
    testMatch.same(Object.keys(exampleOf(filter['requestBody'])), testMatch.someOf(['where']));
    const one = paths['/playbook-orders/orders/{orderId}']?.['get'] ?? {};
    const order = exampleOf((one['responses'] as Json)['200']);
    assert.notEqual(order['id'], (order['lines'] as Json[])[0]?.['productId']);
  });

  test('[playbook-t115] the samples of a request are a request the server takes', async () => {
    const create = (await pathsOf())['/playbook-orders/orders']?.['post'] ?? {};
    const [key] = create['parameters'] as Json[];
    const reply = await place(
      ZOFIA_KEY,
      String(key?.['example']),
      exampleOf(create['requestBody']),
    );
    assert.equal(reply.status, 201);
    const order = jsonOf(reply);
    const read = await send({
      method: 'GET',
      path: `/orders/${String(order['id'])}`,
      headers: { 'api-key': ZOFIA_KEY },
    });
    assert.equal(jsonOf(read)['email'], order['email']);
  });
});

describe('the customers of the orders', () => {
  test('[playbook-t116] without a key of ORDERS_API_KEYS every orders route answers 401', async () => {
    assert.equal((await send({ method: 'GET', path: '/orders' })).status, 401);
    const wrong = await send({ method: 'GET', path: '/orders', headers: { 'api-key': 'wrong' } });
    assert.equal(wrong.status, 401);
    // A malformed entry of the config is no key.
    const broken = await send({ method: 'GET', path: '/orders', headers: { 'api-key': 'broken' } });
    assert.equal(broken.status, 401);
    assert.equal((await place('', crypto.randomUUID(), await orderOf(ZOFIA))).status, 401);
    assert.equal((await send({ method: 'GET', path: '/infra/openapi.json' })).status, 200);
  });

  test('[playbook-t117] a customer lists and reads only its own orders', async () => {
    const mine = jsonOf(await place(JURGEN_KEY, crypto.randomUUID(), await orderOf(JURGEN)));
    const listOf = async (apiKey: string): Promise<string[]> =>
      (
        jsonOf(await send({ method: 'GET', path: '/orders', headers: { 'api-key': apiKey } }))[
          'items'
        ] as Json[]
      ).map((o) => String(o['id']));
    testMatch.same(await listOf(JURGEN_KEY), [mine['id']]);
    assert.ok(!(await listOf(ZOFIA_KEY)).includes(String(mine['id'])));
    const read = (apiKey: string): Promise<HttpReply> =>
      send({
        method: 'GET',
        path: `/orders/${String(mine['id'])}`,
        headers: { 'api-key': apiKey },
      });
    assert.equal((await read(JURGEN_KEY)).status, 200);
    assert.equal((await read(ZOFIA_KEY)).status, 404);
  });

  test('[playbook-t118] an idempotency key is the customer’s own and holds one order', async () => {
    const key = crypto.randomUUID();
    const first = await place(ZOFIA_KEY, key, await orderOf(ZOFIA));
    assert.equal(first.status, 201);
    const id = jsonOf(first)['id'];
    // The same key with the same order: the first order again.
    const again = await place(ZOFIA_KEY, key, await orderOf(ZOFIA));
    assert.equal(jsonOf(again)['id'], id);
    // The same key with another order: refused.
    const other = await place(ZOFIA_KEY, key, await orderOf(ZOFIA, { note: 'another order' }));
    assert.equal(other.status, 422);
    assert.equal(jsonOf(other)['name'], 'velo.orders.IdempotencyKeyReusedError');
    // Another customer with the same key places its own order.
    const jurgen = await place(JURGEN_KEY, key, await orderOf(JURGEN, { note: 'another order' }));
    assert.equal(jurgen.status, 201);
    assert.notEqual(jsonOf(jurgen)['id'], id);
  });
});

describe('the list of the orders follows pag', () => {
  /** A list call of Jürgen; the body makes it `POST /orders/filter`. */
  const list = (path: string, body?: Json): Promise<HttpReply> =>
    send({
      method: body === undefined ? 'GET' : 'POST',
      path,
      headers: { 'api-key': JURGEN_KEY },
      ...(body === undefined ? {} : { body }),
    });

  test('[playbook-t119] GET takes only the paging; the filters go to POST /orders/filter', async () => {
    // A gift sent to the branch in Reykjavík: no other order goes there.
    const gift = await orderOf(JURGEN, { address: addressIn('reykjavik'), note: 'filter' });
    await place(JURGEN_KEY, crypto.randomUUID(), gift);
    const all = await list('/orders?limit=100&status=paid');
    // A filter in the query is no filter.
    assert.ok((jsonOf(all)['items'] as Json[]).length > 0);
    const found = await list('/orders/filter?limit=1', {
      where: [
        { name: 'status', op: 'in', values: ['draft', 'paid'] },
        { name: 'address.city', op: 'eq', values: ['Reykjavík'] },
      ],
      orderBy: [{ name: 'createdAt', direction: 'desc' }],
    });
    assert.equal(found.status, 200);
    testMatch.same(jsonOf(found)['pagination'], { limit: 1, offset: 0, total: 1 });
    testMatch.like((jsonOf(found)['items'] as Json[])[0]?.['address'], { city: 'Reykjavík' });
  });

  test('[playbook-t120] a field or an operator the list does not take is a 422 that names the allowed ones', async () => {
    const refused = await list('/orders/filter', {
      where: [{ name: 'paymentToken', op: 'eq', values: ['x'] }],
    });
    assert.equal(refused.status, 422);
    testMatch.like(jsonOf(refused), {
      name: 'leyyo.core.ValidationError',
      items: [{ params: { path: '$.where[0].name' } }],
    });
    const wrongOp = await list('/orders/filter', {
      where: [{ name: 'total', op: 'starts', values: [1] }],
    });
    assert.equal(wrongOp.status, 422);
  });
});
