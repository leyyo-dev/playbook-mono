import { BadRequestError, Field, Fqn } from '@leyyo/core';
import { Body, HttpList, PageQuery } from '@leyyo/common-http';
import { FQN } from './fqn.ts';

/** One condition of a filter: a field of the record, an operator and its values. */
@Fqn(FQN.of('FilterCondition'))
export class FilterConditionDto {
  /** A field of the record, dotted for a nested one. */
  @Field('text') name!: string;
  /** `eq`, `in`, `starts`, `true`, ...: which ones depends on the field's type. */
  @Field('text') op!: string;
  /** None, one, two (a range) or any number, as the operator takes. */
  @Field('unknown[] | undefined') values?: unknown[];
}

/** One field a list is sorted by. */
@Fqn(FQN.of('FilterOrder'))
export class FilterOrderDto {
  @Field('text') name!: string;
  /** `asc` or `desc`. */
  @Field('text') direction!: string;
}

/**
 * The input of `POST .../filter?limit=&offset=`: the paging in the query, the search, the
 * conditions (joined with AND) and the sort in the body. Every part is optional.
 */
export class FilterInput extends PageQuery {
  /** Free text, looked for in every text field of the record (case-insensitive). */
  @Body() @Field('text | undefined') query?: string;
  @Body()
  @Field('leyyo.playbook.orders.FilterCondition[] | undefined')
  where?: FilterConditionDto[];
  @Body() @Field('leyyo.playbook.orders.FilterOrder[] | undefined') orderBy?: FilterOrderDto[];
}

/** The type of a field a list may be filtered and sorted by. */
type FilterFieldType = 'text' | 'number' | 'boolean';

/** A field a list may be filtered and sorted by: its type and how to read it from a record. */
interface FilterField<T> {
  readonly type: FilterFieldType;
  readonly of: (record: T) => unknown;
}

/** The fields a list allows, by their names in a filter. */
export type FilterFields<T> = Readonly<Record<string, FilterField<T>>>;

/** How many values an operator takes: none, one, two (a range) or at least one. */
type Arity = 0 | 1 | 2 | 'many';

const ARITY: Readonly<Record<string, Arity>> = {
  null: 0,
  'not-null': 0,
  undefined: 0,
  'not-undefined': 0,
  true: 0,
  false: 0,
  eq: 1,
  'not-eq': 1,
  gt: 1,
  gte: 1,
  lt: 1,
  lte: 1,
  starts: 1,
  'not-starts': 1,
  ends: 1,
  'not-ends': 1,
  contains: 1,
  'not-contains': 1,
  between: 2,
  'not-between': 2,
  in: 'many',
  'not-in': 'many',
};

const COMMON_OPS = ['eq', 'not-eq', 'null', 'not-null', 'undefined', 'not-undefined'];
const ORDERED_OPS = ['gt', 'gte', 'lt', 'lte', 'between', 'not-between', 'in', 'not-in'];

/**
 * The operators per type. `matches` is left out: a pattern from the caller could make the server
 * spend its time on one call. Operators of arrays and objects have no field here.
 */
const OPS_OF: Readonly<Record<FilterFieldType, readonly string[]>> = {
  text: [
    ...COMMON_OPS,
    ...ORDERED_OPS,
    'starts',
    'not-starts',
    'ends',
    'not-ends',
    'contains',
    'not-contains',
  ],
  number: [...COMMON_OPS, ...ORDERED_OPS],
  boolean: [...COMMON_OPS, 'true', 'false'],
};

/** The JavaScript type of the values of a field type. */
const JS_TYPE_OF: Readonly<Record<FilterFieldType, string>> = {
  text: 'string',
  number: 'number',
  boolean: 'boolean',
};

/** A condition checked against the allowed fields, ready to run. */
interface Condition<T> {
  readonly field: FilterField<T>;
  readonly op: string;
  readonly values: readonly unknown[];
}

/**
 * Filters, sorts and pages a list kept in memory by a filter request (the `pag` rule): only the
 * fields a list allows, each operator checked against the field's type and the number of its
 * values. A name, an operator or a value the list does not take is a `BadRequestError`; nothing
 * from the caller is used unchecked.
 */
class ListFilter {
  /**
   * The records that match the search and every condition, sorted as asked (in their own order
   * otherwise).
   * @throws {BadRequestError} for a field, an operator, a value or a direction the list does not take.
   */
  apply<T>(records: readonly T[], input: FilterInput, fields: FilterFields<T>): T[] {
    const conditions = (input.where ?? []).map((c, index) => this._condition(c, index, fields));
    const query = input.query?.trim().toLowerCase() ?? '';
    const texts = Object.values(fields).filter((f) => f.type === 'text');
    const matched = records.filter(
      (r) =>
        (query === '' ||
          texts.some((f) => {
            const value = f.of(r);
            return typeof value === 'string' && value.toLowerCase().includes(query);
          })) &&
        conditions.every((c) => this._matches(c.field.of(r), c.op, c.values)),
    );
    const orders = (input.orderBy ?? []).map((o, index) => this._order(o, index, fields));
    if (orders.length === 0) {
      return matched;
    }
    return matched.sort((a, b) => {
      for (const { field, sign } of orders) {
        const order = this._compare(field.of(a), field.of(b));
        if (order !== 0) {
          return order * sign;
        }
      }
      return 0;
    });
  }

  /** A page of a list: `{ items, pagination }` with `limit`, `offset` and `total`. */
  page<T>(all: readonly T[], paging: PageQuery): HttpList<T> {
    const items = all.slice(paging.offset, paging.offset + paging.limit);
    return HttpList.of(items, { limit: paging.limit, offset: paging.offset, total: all.length });
  }

  private _condition<T>(
    c: FilterConditionDto,
    index: number,
    fields: FilterFields<T>,
  ): Condition<T> {
    const field = this._field(c.name, `where.${String(index)}.name`, fields);
    if (!OPS_OF[field.type].includes(c.op)) {
      throw new BadRequestError({ field: `where.${String(index)}.op`, value: c.op });
    }
    const values = c.values ?? [];
    const arity = ARITY[c.op];
    const isCountRight = arity === 'many' ? values.length > 0 : values.length === arity;
    const isTypeRight = values.every((v) => typeof v === JS_TYPE_OF[field.type]);
    if (!isCountRight || !isTypeRight) {
      throw new BadRequestError({ field: `where.${String(index)}.values`, op: c.op });
    }
    return { field, op: c.op, values };
  }

  private _order<T>(
    o: FilterOrderDto,
    index: number,
    fields: FilterFields<T>,
  ): { readonly field: FilterField<T>; readonly sign: number } {
    const field = this._field(o.name, `orderBy.${String(index)}.name`, fields);
    if (o.direction !== 'asc' && o.direction !== 'desc') {
      throw new BadRequestError({
        field: `orderBy.${String(index)}.direction`,
        value: o.direction,
      });
    }
    return { field, sign: o.direction === 'asc' ? 1 : -1 };
  }

  private _field<T>(name: string, path: string, fields: FilterFields<T>): FilterField<T> {
    const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
    if (field === undefined) {
      throw new BadRequestError({ field: path, value: name });
    }
    return field;
  }

  private _matches(value: unknown, op: string, values: readonly unknown[]): boolean {
    const [a, b] = values;
    switch (op) {
      case 'null':
        return value === null;
      case 'undefined':
        return value === undefined;
      case 'true':
        return value === true;
      case 'false':
        return value === false;
      case 'eq':
        return value === a;
      case 'gt':
        return this._isSet(value) && this._compare(value, a) > 0;
      case 'gte':
        return this._isSet(value) && this._compare(value, a) >= 0;
      case 'lt':
        return this._isSet(value) && this._compare(value, a) < 0;
      case 'lte':
        return this._isSet(value) && this._compare(value, a) <= 0;
      case 'between':
        return this._isSet(value) && this._compare(value, a) >= 0 && this._compare(value, b) <= 0;
      case 'in':
        return values.includes(value);
      case 'starts':
        return typeof value === 'string' && value.startsWith(String(a));
      case 'ends':
        return typeof value === 'string' && value.endsWith(String(a));
      case 'contains':
        return typeof value === 'string' && value.includes(String(a));
      default:
        // `not-x` is the opposite of `x`; the operators were checked before.
        return !this._matches(value, op.slice('not-'.length), values);
    }
  }

  private _isSet(value: unknown): boolean {
    return value !== undefined && value !== null;
  }

  /** Orders two values of a field; a missing value last. */
  private _compare(a: unknown, b: unknown): number {
    if (!this._isSet(a) || !this._isSet(b)) {
      return Number(!this._isSet(a)) - Number(!this._isSet(b));
    }
    if (typeof a === 'number' && typeof b === 'number') {
      return a - b;
    }
    return String(a).localeCompare(String(b));
  }
}

/** Filters, sorts and pages the lists of the orders API. */
export const listFilter = new ListFilter();
