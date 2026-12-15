/** A request the server can't do, with the reason (the API answers 400). */
export class RunRequestError extends Error {}

/** A request that came too late or doesn't fit the state things are in (the API answers 409). */
export class ConflictError extends Error {}
