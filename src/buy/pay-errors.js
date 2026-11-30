// The two failures the CLI maps to exit 4 and exit 6. One class
// per code, so the mapping is `instanceof` and never a message match.

/** The rail said nothing, or said no, after a signature existed. @extends Error */
export class OutcomeUnknown extends Error {
  /** @param {string} message @param {{ status?: number, body?: string }} [detail] */
  constructor(message, detail = {}) {
    super(message);
    this.name = "OutcomeUnknown";
    this.status = detail.status;
    this.body = detail.body;
  }
}

/** Paid, but the resource failed: exit 6, never a retry. @extends Error */
export class RemoteFailed extends Error {
  /** @param {number} status @param {string} body @param {string} [tx] */
  constructor(status, body, tx) {
    super(`paid, but the resource answered ${status}`);
    this.name = "RemoteFailed";
    this.status = status;
    this.body = body;
    this.tx = tx;
  }
}