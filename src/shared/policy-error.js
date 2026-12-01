// The one error class for "the policy said no". It lives in its own module so
// policy-schema.js and allow.js can both throw it without a circular import;
// policy.js re-exports it for the modules that already import it from there.

export class PolicyError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "PolicyError";
  }
}