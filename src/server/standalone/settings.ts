import { Config, Schema, SchemaTransformation } from "effect";

const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/u;

const Email = Schema.String.check(Schema.isPattern(EMAIL));

const EmailList = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Array(Email).check(Schema.isMinLength(1), Schema.isUnique()),
    SchemaTransformation.transform<readonly string[], string>({
      decode: (list) =>
        list
          .split(",")
          .map((email) => email.trim().toLowerCase())
          .filter((email) => email !== ""),
      encode: (emails) => emails.join(","),
    }),
  ),
);

const TeamDomain = Schema.String.check(
  Schema.isPattern(/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/iu),
);

const Audience = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

export const allowedEmails = Config.schema(EmailList, "ACCESS_ALLOWED_EMAILS");

export const accessSettings = Config.all({
  teamDomain: Config.schema(TeamDomain, "ACCESS_TEAM_DOMAIN"),
  audience: Config.schema(Audience, "ACCESS_AUD"),
  mcpAudience: Config.schema(Audience, "ACCESS_MCP_AUD"),
  emails: allowedEmails,
});

export type AccessSettings = Config.Success<typeof accessSettings>;
