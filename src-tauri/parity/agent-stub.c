// A fake agent CLI for launch-live: a program of its own name (what a terminal shows in front), run by agent-stub.sh.
#include <libgen.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>
int main(int argc, char **argv) {
  char *name = strdup(basename(argv[0])), *script = getenv("PARITY_AGENT_SH");
  if (!script) return 97;
  char **args = calloc(argc + 4, sizeof *args);
  args[0] = "sh"; args[1] = script; args[2] = name;
  for (int i = 1; i < argc; i++) args[i + 2] = argv[i];
  pid_t child = fork();
  if (child == 0) { execv("/bin/sh", args); _exit(98); }
  int status = 0;
  while (waitpid(child, &status, 0) < 0) {}
  return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
