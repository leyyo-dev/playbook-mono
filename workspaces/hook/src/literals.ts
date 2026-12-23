// The literals of the package get their FQNs here (the literal files hold only their
// lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { FQN } from './namespace.ts';
import { ErrorRuleLevelItems } from './error-watch/error-rule-level.ts';
import { HookBrokerDriverItems } from './hook-broker-driver.ts';
import { HookStoreDriverItems } from './hook-store-driver.ts';

defineLiteral(HookBrokerDriverItems, FQN.of('HookBrokerDriver'));
defineLiteral(HookStoreDriverItems, FQN.of('HookStoreDriver'));
defineLiteral(ErrorRuleLevelItems, FQN.of('ErrorRuleLevel'));
