export const askedByPerson = ({ headers }: Request): boolean => {
  const destination = headers.get("sec-fetch-dest");
  if (destination === null || destination === "document") {
    return true;
  }
  return (
    destination === "empty" &&
    headers.get("sec-fetch-mode") !== "no-cors" &&
    headers.get("accept")?.includes("application/json") === true
  );
};
