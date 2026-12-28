// The application without its start: its controllers and hosts. `main.ts` starts it; tests
// import this file and mount what they need.
import './leyyo/guard.ts';
import './literals.ts';
// The hosts of the document and its page join the container on import.
import '@leyyo/doc-openapi';
import '@leyyo/doc-swagger-ui';

export { OrdersAppSetup } from './app-setup.service.ts';
export { OrdersController } from './orders/orders.controller.ts';
export { OrderStore } from './orders/order-store.service.ts';
