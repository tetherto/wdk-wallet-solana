/** An error for a token whose mint carries the Token-2022 non-transferable extension. */
export class NonTransferableTokenError extends WdkError {
}
/** An error for a token whose mint carries a Token-2022 transfer hook with a hook program set. */
export class TransferHookNotSupportedError extends WdkError {
}
/** An error for a token whose mint is configured for Token-2022 confidential transfers. */
export class ConfidentialTransferNotSupportedError extends WdkError {
}
/** An error for a transfer whose destination token account is, or would be created, frozen. */
export class FrozenTokenAccountError extends WdkError {
}
/**
 * An error for a signed transaction whose broadcast failed. It carries the transaction's signature, which is its
 * id, so the caller can look the transaction up before retrying.
 *
 * Its `reason` is `'BROADCAST_REFUSED'` when the provider answered that it refused the transaction (a preflight or
 * validation error), and `'BROADCAST_OUTCOME_UNKNOWN'` for any other failure, such as a timeout, after which the
 * transaction may still land.
 */
export class BroadcastError extends ProviderError {
    /**
     * Creates a new broadcast error.
     *
     * @param {string} message - The error's message.
     * @param {{ reason: string, signature: string } & ErrorOptions} options - The error's options.
     */
    constructor(message: string, options: {
        reason: string;
        signature: string;
    } & ErrorOptions);
    /**
     * The transaction's signature (base58-encoded), which is its id.
     *
     * @type {string}
     */
    signature: string;
}
import { ProviderError, WdkError } from '@tetherto/wdk-wallet';
