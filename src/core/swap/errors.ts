/** Swap and protocol errors (satkas `swap_errors.py` names). `name` is set explicitly so minification cannot change it. */
export class SwapError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SwapError';
  }
}

function define(name: string) {
  return class extends SwapError {
    constructor(message: string, options?: ErrorOptions) {
      super(message, options);
      this.name = name;
    }
  };
}

/** The maker refused, or its quote / response breaks a taker rule. Nothing is at stake. */
export class SwapRejected extends define('SwapRejected') {}
/** The P2SH address we derive differs from the one the maker announced. */
export class ContractMismatch extends define('ContractMismatch') {}
export class InvoiceInvalid extends define('InvoiceInvalid') {}
export class PreimageInvalid extends define('PreimageInvalid') {}
export class SwapExpired extends define('SwapExpired') {}
/** A signed envelope is malformed or its signature does not verify. */
export class SignatureInvalid extends define('SignatureInvalid') {}
/** A response is validly signed, but not by the maker identity we pinned. */
export class MakerIdentityMismatch extends define('MakerIdentityMismatch') {}
/** Unsigned `{"error": "..."}` answer from the maker. Shown to the user, never acted upon. */
export class MakerRefusal extends define('MakerRefusal') {}
export class TransportError extends define('TransportError') {}
export class NodeUnavailable extends define('NodeUnavailable') {}
