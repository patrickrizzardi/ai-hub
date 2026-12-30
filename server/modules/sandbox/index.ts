export {
  answer,
  CONNECT_TIMEOUT_MS,
  connectFor,
  defaultDial,
  defaultResolve,
  IDLE_TIMEOUT_MS,
  localAddresses,
  openChecked,
} from './egress';
export type { ProxyDeps, Resolve } from './egress';
export { classifyAddress, hostRefusal } from './policy';
export type { AddressClass } from './policy';
export { joinSockets } from './relay';
