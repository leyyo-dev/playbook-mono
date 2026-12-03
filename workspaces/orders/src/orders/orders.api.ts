import { Email, Field, Fqn, Input, Output, Secret } from '@leyyo/core';
import {
  Body,
  contract,
  Get,
  Header,
  HttpApi,
  HttpFilterRequest,
  HttpList,
  PageQuery,
  Path,
  Post,
  Status,
  Throws,
} from '@leyyo/common-http';
import { Example, Summary, Tag } from '@leyyo/doc';
import { IsCountry, IsCurrency, IsLocale } from '@leyyo/rule-format';
import {
  IsIban,
  IsPhoneNumber,
  IsUuid,
  Max,
  MaxLength,
  Min,
  MinLength,
} from '@leyyo/rule-validator';
import { BadRequestError, NotFoundError } from '@leyyo/core';
import type { OrderStatus } from '../order-status.ts';
import { IdempotencyKeyReusedError } from './errors/idempotency-key-reused.error.ts';

/** Where an order goes. */
@Fqn('leyyo.playbook.orders.Address')
export class AddressDto {
  @Field('leyyo.core.PlainText')
  @MaxLength(60)
  street!: string;
  @Example('Istanbul')
  @Example('Ankara')
  @Field('leyyo.core.PlainText')
  city!: string;
  /**
   * Two letters of ISO 3166-1.
   * @see ISO 3166-1
   */
  @Field('leyyo.core.PlainText')
  @IsCountry()
  country!: string;
  @Field('leyyo.core.PlainText | undefined')
  @MinLength(5)
  @MaxLength(5)
  zip?: string;
}

/** One product of an order. */
@Fqn('leyyo.playbook.orders.OrderLine')
export class OrderLineDto {
  @Field('leyyo.core.PlainText')
  @IsUuid()
  productId!: string;
  @Field('leyyo.core.Integer')
  @Min(1)
  @Max(99)
  quantity!: number;
  @Field('number')
  @Min(0)
  price!: number;
  @Field('leyyo.core.PlainText')
  @IsCurrency()
  currency!: string;
}

/** What a client sends to place an order; the example of the class fills `note`. */
@Fqn('leyyo.playbook.orders.NewOrder')
@Example({ note: 'Leave it at the door' })
export class NewOrderDto {
  /**
   * Sent again with the same key and the same order, the order is placed once; the same key with
   * another order is a 422. Each customer has its own keys.
   */
  @Header('Idempotency-Key')
  @Field('leyyo.core.PlainText')
  @IsUuid()
  idempotencyKey!: string;
  @Body()
  @Field('leyyo.core.PlainText')
  @Email()
  email!: string;
  @Body()
  @Field('leyyo.core.PlainText')
  @IsPhoneNumber()
  phone!: string;
  @Body()
  @Field('leyyo.playbook.orders.Address')
  address!: AddressDto;
  @Body()
  @Field('leyyo.playbook.orders.OrderLine[]')
  lines!: OrderLineDto[];
  @Body()
  @Example('gift')
  @Example('express')
  @Field('List<leyyo.core.PlainText> | undefined')
  tags?: string[];
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  note?: string;
  /** The account the refunds go to. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  @IsIban()
  refundIban?: string;
  /** The token of the card at the payment provider; never logged. */
  @Body()
  @Field('leyyo.core.PlainText')
  @Secret()
  @MinLength(8)
  paymentToken!: string;
}

/** An order as the shop keeps it. */
@Fqn('leyyo.playbook.orders.Order')
export class OrderDto {
  @Field('leyyo.core.PlainText')
  @IsUuid()
  id!: string;
  @Field('leyyo.playbook.orders.OrderStatus')
  status!: OrderStatus;
  @Field('leyyo.core.PlainText')
  @Email()
  email!: string;
  @Field('leyyo.playbook.orders.Address')
  address!: AddressDto;
  @Field('leyyo.playbook.orders.OrderLine[]')
  lines!: OrderLineDto[];
  @Field('number')
  @Min(0)
  total!: number;
  @Field('date')
  createdAt!: Date;
}

/** The order a route is about. */
@Fqn('leyyo.playbook.orders.OrderId')
export class OrderIdDto {
  @Path()
  @Field('leyyo.core.PlainText')
  @IsUuid()
  orderId!: string;
}

/** The orders to list: `limit` and `offset` only (`pag`); the filters go to `POST /orders/filter`. */
@Fqn('leyyo.playbook.orders.OrderQuery')
export class OrderQuery extends PageQuery {
  /** The language of the texts of the answer. */
  @Header('Accept-Language')
  @Field('leyyo.core.PlainText | undefined')
  @IsLocale()
  language?: string;
}

/**
 * The orders to find: `limit` and `offset` in the query; the search, the conditions and the sort
 * in the body (`HttpFilterRequest`). The fields: `status`, `email`, `address.country`, `address.city`,
 * `total` and `createdAt` (ISO 8601).
 * @see ISO 8601
 */
@Fqn('leyyo.playbook.orders.OrderFilter')
export class OrderFilter extends HttpFilterRequest {
  /** The language of the texts of the answer. */
  @Header('Accept-Language')
  @Field('leyyo.core.PlainText | undefined')
  @IsLocale()
  language?: string;
}

/** The orders of the shop. */
@HttpApi('/orders')
@Tag('orders')
export class OrdersApi {
  /** The orders of the caller's customer, newest first (`limit`, `offset`). */
  @Get()
  @Summary('Lists the orders')
  @Input(OrderQuery)
  @Output(HttpList.type(OrderDto))
  list(input: OrderQuery): Promise<HttpList<OrderDto>> {
    return contract(input);
  }

  /** The orders of the caller's customer that match a filter, newest first unless sorted. */
  @Post('/filter')
  @Summary('Finds orders')
  @Input(OrderFilter)
  @Output(HttpList.type(OrderDto))
  @Status(200)
  @Throws(BadRequestError)
  filter(input: OrderFilter): Promise<HttpList<OrderDto>> {
    return contract(input);
  }

  /** One order of the caller's customer. */
  @Get('/:orderId')
  @Summary('One order')
  @Input(OrderIdDto)
  @Output(OrderDto)
  @Throws(NotFoundError)
  one(input: OrderIdDto): Promise<OrderDto> {
    return contract(input);
  }

  /** Places an order. */
  @Post()
  @Summary('Places an order')
  @Input(NewOrderDto)
  @Output(OrderDto)
  @Throws(IdempotencyKeyReusedError)
  create(input: NewOrderDto): Promise<OrderDto> {
    return contract(input);
  }
}
