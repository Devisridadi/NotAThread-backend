/** Runs a command-line task: one clear line on failure, no stack trace or connection details. */
export async function runScript(task: () => Promise<void>): Promise<void> {
  try {
    await task();
  } catch (error) {
    const failure = error as { message?: string; code?: string; cause?: { message?: string; code?: string } };
    const code = failure.cause?.code ?? failure.code;
    const message =
      code === 'ECONNREFUSED'
        ? 'The database is not reachable. Start it with: npm run pg:start'
        : (failure.cause?.message ?? failure.message ?? 'The command failed.');
    console.error(message);
    process.exitCode = 1;
  }
}
