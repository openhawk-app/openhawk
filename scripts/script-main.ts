import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Data, Effect, Runtime } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export class ScriptFailure extends Data.TaggedError("ScriptFailure")<{
  readonly message: string;
}> {
  public override readonly [Runtime.errorReported] = false;
}

export const runScript = <Failure>(
  program: Effect.Effect<
    void,
    Failure | ScriptFailure,
    NodeServices.NodeServices
  >,
): void => {
  NodeRuntime.runMain(
    program.pipe(
      Effect.tapError((failure) =>
        failure instanceof ScriptFailure
          ? Console.error(failure.message)
          : Effect.void,
      ),
      Effect.provide(NodeServices.layer),
    ),
  );
};

export const runCommand = Effect.fn("runCommand")(function* runCommand(
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  cwd?: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const code = yield* spawner.exitCode(
    ChildProcess.make(command, args, {
      cwd,
      env,
      extendEnv: true,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
  if (code !== ChildProcessSpawner.ExitCode(0)) {
    return yield* new ScriptFailure({
      message: `${command} ${args.join(" ")} exited with ${code}`,
    });
  }
  return yield* Effect.void;
});
