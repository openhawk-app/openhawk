export const setupRequired = () =>
  Response.json(
    { error: "app_needs_setup" },
    {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "60" },
    },
  );
