const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;

export const sessionIdOf = (text: string): string =>
  UUID.test(text) ? text.toLowerCase() : text;
