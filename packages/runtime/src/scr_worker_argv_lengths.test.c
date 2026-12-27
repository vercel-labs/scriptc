/* Regression checks for argv compaction in a Worker. A Worker's arguments
 * carry their byte lengths (scr_context_argv_lengths), since an entry may hold
 * NUL bytes, and process.argv decodes each entry with its length. Taking an
 * entry out of argv (the internal fork marker in scr_lib_init, or a leading
 * runtime flag through scr_lib_take_flag_value) shifts the pointer array; the
 * lengths must shift with it, or every later entry is decoded with the length
 * of the entry before it. Each case takes a long entry followed by short
 * ones, so a stale length reads past the short entry's allocation.
 *
 * The runner compiles this file with ASan + UBSan + the RC audit, so such an
 * over-read is a deterministic heap-buffer-overflow, and a compaction that
 * leaks its arrays fails at exit.
 */
#undef NDEBUG
#include "scr_runtime.h"
#include "scr_worker.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

typedef struct {
  const char *data;
  size_t len;
} Arg;

#define ARG(text) {text, sizeof text - 1}

typedef struct {
  const Arg *input;     /* the Worker's arguments, the script path first */
  size_t input_count;
  const char *flag;     /* a flag scr_lib_take_flag_value takes, or NULL */
  const char *flag_value;
  const Arg *expected;  /* process.argv after the leading "scriptc" */
  size_t expected_count;
} Case;

static char long_flag[300];
static char long_value[300 - sizeof "--test-reporter="];

static const Arg fork_input[] = {
    ARG("/tmp/worker.js"),
    ARG("--scriptc-fork=-1,18446744073709551615,18446744073709551615"),
    ARG("x"),
    ARG("a\0b"),
};
static const Arg fork_expected[] = {ARG("/tmp/worker.js"), ARG("x"), ARG("a\0b")};

static Arg flag_input[4];
static const Arg flag_expected[] = {ARG("/tmp/worker.js"), ARG("y"), ARG("c\0d")};

static Arg both_input[5];
static const Arg both_expected[] = {ARG("/tmp/worker.js"), ARG("z"), ARG("")};

static Case cases[3];

static void check_argv(const Case *c) {
  ScrArr *argv = scr_process_argv();
  assert(argv && scr_arr_len(argv) == c->expected_count + 1);
  for (size_t i = 0; i < c->expected_count; i++) {
    ScrStr *entry = (ScrStr *)scr_arr_get_ref(argv, (double)(i + 1));
    assert(entry->len == c->expected[i].len);
    assert(memcmp(entry->data, c->expected[i].data, entry->len) == 0);
    scr_str_release(entry);
  }
  scr_arr_release(argv);
}

static int entry(uint32_t root) {
  const Case *c = &cases[root];
  scr_init();
  scr_lib_init(scr_worker_argc(), scr_worker_argv());
  if (c->flag) {
    const char *value = NULL;
    assert(scr_lib_take_flag_value(c->flag, &value));
    assert(value && strcmp(value, c->flag_value) == 0);
  }
  check_argv(c);
  return (int)root;
}

static ScrArr *arguments_for(const Case *c) {
  ScrArr *arguments = scr_arr_new(SCR_ELEM_STR, 0);
  for (size_t i = 0; i < c->input_count; i++)
    scr_arr_push_ref(arguments, scr_str_new(c->input[i].data, c->input[i].len));
  return arguments;
}

int main(void) {
  scr_init();
  scr_lib_init(0, NULL);
  memset(long_value, 'r', sizeof long_value - 1);
  snprintf(long_flag, sizeof long_flag, "--test-reporter=%s", long_value);
  Arg flag = {long_flag, strlen(long_flag)};

  flag_input[0] = (Arg)ARG("/tmp/worker.js");
  flag_input[1] = flag;
  flag_input[2] = (Arg)ARG("y");
  flag_input[3] = (Arg)ARG("c\0d");

  /* Two compactions in a row: the second shifts the copy the first made. */
  both_input[0] = (Arg)ARG("/tmp/worker.js");
  both_input[1] = fork_input[1];
  both_input[2] = flag;
  both_input[3] = (Arg)ARG("z");
  both_input[4] = (Arg)ARG("");

  cases[0] = (Case){fork_input, 4, NULL, NULL, fork_expected, 3};
  cases[1] = (Case){flag_input, 4, "--test-reporter", long_value, flag_expected, 3};
  cases[2] = (Case){both_input, 5, "--test-reporter", long_value, both_expected, 3};

  enum { CASES = sizeof cases / sizeof cases[0] };
  ScrMailbox *mailbox = scr_mailbox_new();
  assert(mailbox);
  for (unsigned i = 0; i < CASES; i++) {
    ScrMessage *wire = scr_message_encode(scr_dyn_undefined());
    assert(wire);
    ScrArr *arguments = arguments_for(&cases[i]);
    ScrStr *name = scr_str_new("WorkerThread", 12);
    ScrWorkerThread *worker =
        scr_worker_thread_start(entry, i, wire, false, mailbox, arguments, 0, NULL, name, 0, NULL, false);
    scr_str_release(name);
    scr_arr_release(arguments);
    assert(worker && !scr_exc_pending());
    bool exited = false;
    while (!exited) {
      ScrMailEvent *event = scr_mailbox_take(mailbox);
      if (!event) {
        scr_mailbox_wait(mailbox, 1000);
        continue;
      }
      assert(event->source == scr_worker_thread_id(worker));
      if (event->kind == SCR_WORKER_EXIT) {
        assert(event->code == (int)i);
        exited = true;
      } else {
        assert(event->kind == SCR_WORKER_ONLINE);
      }
      scr_mail_event_free(event);
    }
    scr_worker_thread_join(worker);
    scr_worker_thread_release(worker);
  }
  scr_mailbox_release(mailbox);
  scr_context_cleanup();
  puts("worker argv compaction keeps argument lengths aligned");
}
