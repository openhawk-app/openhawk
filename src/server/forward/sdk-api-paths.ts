const EXACT: ReadonlySet<string> = new Set([
  "/api/surveys",
  "/api/early_access_features",
  "/api/web_experiments",
  "/api/product_tours",
  "/api/feature_flag/local_evaluation",
  "/api/push_subscriptions",
]);

const SUBTREES = [
  "/api/conversations/v1/widget/",
  "/api/messaging/",
  "/api/projects/@current/messaging/",
  "/api/environments/@current/llm_prompts/",
];

const REMOTE_CONFIG =
  /^\/api\/projects\/@current\/feature_flags\/[^/]+\/remote_config$/u;

export const calledBySdks = (pathname: string): boolean => {
  const trimmed = pathname.replace(/(?<!\/)\/+$/u, "");
  return (
    EXACT.has(trimmed) ||
    REMOTE_CONFIG.test(trimmed) ||
    SUBTREES.some((subtree) => `${trimmed}/`.startsWith(subtree))
  );
};
