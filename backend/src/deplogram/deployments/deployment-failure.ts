/**
 * NairaCloud deliberately withholds raw build output because it can contain
 * secrets. Add the common explanation for exit code 137 (a SIGKILL, usually
 * the container memory limit) so older releases and generic provider errors
 * still tell the user why the build stopped.
 */
export function describeBuildFailure(message: string): string {
  if (/\bexit code 137\b/i.test(message) && !/out of memory|memory limit/i.test(message)) {
    return message.replace(/\bexit code 137\b/i, 'exit code 137 (killed, likely because it ran out of memory)');
  }
  return message;
}
