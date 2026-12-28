// The literals of the package get their FQNs here (the literal files hold only their
// lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { OrderStatusItems } from './order-status.ts';

defineLiteral(OrderStatusItems, FQN.of('OrderStatus'));
