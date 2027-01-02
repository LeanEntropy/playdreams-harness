// The error whose message is for the user: a build or a release stops with it, without a stack. In a file of
// its own, so that the prototype commands can catch it without loading release code.
export class ReleaseConfigError extends Error {}
