import { deepFreeze } from './deepFreeze';

const asmGsm: readonly string[] = [];

/**
 * Symbols on the NSE ASM / GSM surveillance lists. Maintained by hand and
 * checked by the risk manager (ASM_GSM). Review it every trading day.
 */
export const restrictedConfig = deepFreeze({ asmGsm });

export type RestrictedConfig = typeof restrictedConfig;
