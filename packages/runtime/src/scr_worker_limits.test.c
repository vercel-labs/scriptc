/* Regression checks for the Worker constructor's option validation.
 *
 * Node reports a wrongly typed options.argv as a property error ("The
 * \"options.argv\" property must be an instance of Array"), not an argument
 * error. It also reads every resourceLimits member as an ordinary property
 * get, in its own order: a getter runs with the limits object as receiver, an
 * inherited member is found on the prototype chain, a Proxy answers through
 * its trap, and a throwing getter propagates out of the constructor. A
 * numeric member is read a second time for the value that is applied, so a
 * getter's second answer wins and a throw from it aborts construction. The
 * limits are parsed before stdin, stdout, stderr, transferList and workerData
 * are read, so a limit getter's error wins over a later option's. A heap
 * limit stays refused, whether a literal or a getter asked for it, and only
 * after every member was read, so a later member's getter still runs and its
 * error wins. An omitted env copies the creating thread's environment after
 * the limits are parsed, so a limit getter's change to it reaches the worker.
 *
 * The runner compiles this file with ASan + UBSan + the RC audit, so a read
 * that forgets to release the value it got fails the zero-live-heap audit at
 * exit.
 */
#include "scr_runtime.h"
#include "scr_worker.h"
#include "scr_dyn_proxy_ops.h"

#include <assert.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>

/* The compiled program entry each started Worker runs: it records the stack
 * size its thread was created with and that it started. The write to
 * entry_stack_mb happens before the release store of entry_done, and the
 * creator reads it after the matching acquire load. */
static atomic_bool entry_done;
static double entry_stack_mb;
static char entry_env[16];

int sc_worker_entry(uint32_t root) {
  double limits[4];
  if (scr_worker_thread_current_limits(limits)) entry_stack_mb = limits[3];
  const char *value = scr_context_getenv("SCR_WORKER_LIMITS_ENV");
  snprintf(entry_env, sizeof entry_env, "%s", value ? value : "");
  atomic_store_explicit(&entry_done, true, memory_order_release);
  return (int)root;
}

/* Clears the entry's records before a Worker is started. */
static void reset_entry(void) {
  entry_stack_mb = 0;
  entry_env[0] = 0;
  atomic_store(&entry_done, false);
}

/* +1 string value. */
static ScrDyn *dyn_string(const char *text) {
  ScrStr *s = scr_str_new(text, strlen(text));
  ScrDyn *value = scr_dyn_new_str(s);
  scr_str_release(s);
  return value;
}

/* The pending exception's text, consumed. */
static void expect_error_text(const char *expected) {
  assert(scr_exc_pending());
  ScrCaught *caught = scr_exc_take();
  ScrStr *text = scr_caught_to_string(caught);
  assert(text->len == strlen(expected) && memcmp(text->data, expected, text->len) == 0);
  scr_str_release(text);
  scr_caught_release(caught);
}

/* Constructs a Worker over `options` (which it borrows) and releases the
 * options' reference. Answers the constructor's result. */
static ScrDyn *construct(ScrDyn *options) {
  ScrStr *filename = scr_str_new("worker.js", 9);
  ScrDyn *worker = scr_worker_new(0, filename, options);
  scr_str_release(filename);
  scr_dyn_release(options);
  return worker;
}

/* Waits for a started Worker's entry to run, then releases the handle. */
static void expect_started(ScrDyn *worker) {
  assert(worker && !scr_exc_pending());
  assert(worker->kind == SCR_DYN_HANDLE && worker->v.handle.tag == SCR_DYNH_WORKER);
  for (int spin = 0; spin < 100000 && !atomic_load_explicit(&entry_done, memory_order_acquire);
       spin++)
    sched_yield();
  assert(atomic_load_explicit(&entry_done, memory_order_acquire));
  scr_dyn_release(worker);
}

/* A ready-to-run options object with `member` set to `value`. */
static ScrDyn *options_with(const char *member, ScrDyn *value) {
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, member, strlen(member), value);
  return options;
}

static int getter_calls;

/* A getter that throws, as a user's resourceLimits getter may. */
static ScrDyn *throw_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  getter_calls++;
  static const char message[] = "rl-boom";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

/* A getter that answers `getter_value` for any member read. */
static double getter_value;
static ScrDyn *number_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  getter_calls++;
  return scr_dyn_new_num(getter_value);
}

/* A getter that answers the next of `getter_answers` on each read, repeating
 * the last answer once the list is spent. */
static double getter_answers[2];
static ScrDyn *sequence_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  size_t at = (size_t)getter_calls < sizeof getter_answers / sizeof getter_answers[0]
                  ? (size_t)getter_calls
                  : sizeof getter_answers / sizeof getter_answers[0] - 1;
  getter_calls++;
  return scr_dyn_new_num(getter_answers[at]);
}

/* A getter that answers a number on its first read and throws on the second,
 * as a numeric member is read twice. */
static ScrDyn *second_read_throw_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  if (getter_calls++ == 0) return scr_dyn_new_num(8);
  static const char message[] = "rl-second-boom";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

/* The order the mixed-member getters ran in: 'o' for an old-generation read,
 * 'y' for a young-generation read. */
static char read_order[8];
static size_t read_order_len;

static void record_read(char member) {
  if (read_order_len + 1 < sizeof read_order) read_order[read_order_len++] = member;
  read_order[read_order_len] = 0;
}

/* An old-generation getter that answers 32 on every read. */
static ScrDyn *old_generation_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record_read('o');
  return scr_dyn_new_num(32);
}

/* A young-generation getter that throws. */
static ScrDyn *young_generation_throw_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record_read('y');
  static const char message[] = "young-boom";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
  return NULL;
}

/* process.env[name] = value on the creating thread. */
static void env_write(const char *name, const char *value) {
  ScrStr *key = scr_str_new(name, strlen(name));
  ScrStr *text = scr_str_new(value, strlen(value));
  scr_env_set(key, text);
  scr_str_release(text);
  scr_str_release(key);
}

/* A stackSizeMb getter that changes the creating thread's environment and
 * answers undefined. */
static ScrDyn *env_change_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  getter_calls++;
  env_write("SCR_WORKER_LIMITS_ENV", "after");
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *getter(ScrDynThunk thunk) {
  return scr_dyn_new_func(scr_closure_new(NULL, 0), thunk, 0, "()", "get");
}

static void limits_with_getter(ScrDyn *options, const char *member, ScrDynThunk thunk) {
  ScrDyn *limits = scr_dyn_new_obj();
  scr_dyn_obj_set_accessor(limits, member, strlen(member), getter(thunk), NULL);
  scr_dyn_obj_set(options, "resourceLimits", 14, limits);
}

static int proxy_get_calls;

/* A Proxy get trap: answers the target's own member, as a forwarding trap
 * does. */
static ScrDyn *proxy_get_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  proxy_get_calls++;
  if (argc < 2 || args[1]->kind != SCR_DYN_STR) return scr_dyn_retain(scr_dyn_undefined());
  const ScrStr *key = args[1]->v.str;
  return scr_dyn_obj_read(args[0], (const char *)key->data, key->len);
}

/* `{ argv: 123 }`: Node's ERR_INVALID_ARG_TYPE names the property. */
static void run_argv_property_case(void) {
  ScrDyn *options = options_with("argv", scr_dyn_new_num(123));
  ScrDyn *worker = construct(options);
  assert(worker == NULL);
  expect_error_text("TypeError [ERR_INVALID_ARG_TYPE]: The \"options.argv\" property must be an "
                    "instance of Array. Received type number (123)");
}

/* A throwing stackSizeMb getter propagates its own error and starts no
 * worker. */
static void run_throwing_getter_case(void) {
  getter_calls = 0;
  ScrDyn *options = scr_dyn_new_obj();
  limits_with_getter(options, "stackSizeMb", throw_thunk);
  ScrDyn *worker = construct(options);
  assert(worker == NULL);
  assert(getter_calls == 1);
  expect_error_text("Error: rl-boom");
}

/* A stackSizeMb getter that answers a number supplies the stack size; the
 * worker starts. The member is read twice, as Node reads it. */
static void run_stack_getter_case(void) {
  getter_calls = 0;
  getter_value = 8;
  reset_entry();
  ScrDyn *options = scr_dyn_new_obj();
  limits_with_getter(options, "stackSizeMb", number_thunk);
  expect_started(construct(options));
  assert(getter_calls == 2);
  assert(entry_stack_mb == 8);
}

/* Node applies the second read's answer: a getter answering 8 and then 5
 * starts the worker with a 5 MB stack. */
static void run_changing_getter_case(void) {
  getter_calls = 0;
  getter_answers[0] = 8;
  getter_answers[1] = 5;
  reset_entry();
  ScrDyn *options = scr_dyn_new_obj();
  limits_with_getter(options, "stackSizeMb", sequence_thunk);
  expect_started(construct(options));
  assert(getter_calls == 2);
  assert(entry_stack_mb == 5);
}

/* A throw from the second read of a numeric member aborts construction, as it
 * does in Node. */
static void run_second_read_throw_case(void) {
  getter_calls = 0;
  ScrDyn *options = scr_dyn_new_obj();
  limits_with_getter(options, "stackSizeMb", second_read_throw_thunk);
  ScrDyn *worker = construct(options);
  assert(worker == NULL);
  assert(getter_calls == 2);
  expect_error_text("Error: rl-second-boom");
}

/* A heap limit a getter asks for is refused, as a literal one is. */
static void run_heap_getter_case(void) {
  getter_calls = 0;
  getter_value = 32;
  ScrDyn *options = scr_dyn_new_obj();
  limits_with_getter(options, "maxOldGenerationSizeMb", number_thunk);
  ScrDyn *worker = construct(options);
  assert(worker == NULL);
  assert(getter_calls == 2);
  expect_error_text("Error [ERR_SCRIPTC_WORKER_HEAP_LIMITS]: worker threads share the process heap, "
                    "so resourceLimits.maxOldGenerationSizeMb cannot be enforced");
}

/* A numeric old-generation member does not stop the reads: the
 * young-generation getter still runs and its error is the one reported, as
 * Node reads old, old, young and propagates it. */
static void run_mixed_heap_case(void) {
  read_order_len = 0;
  read_order[0] = 0;
  ScrDyn *limits = scr_dyn_new_obj();
  scr_dyn_obj_set_accessor(limits, "maxOldGenerationSizeMb", 22, getter(old_generation_thunk), NULL);
  scr_dyn_obj_set_accessor(limits, "maxYoungGenerationSizeMb", 24, getter(young_generation_throw_thunk),
                           NULL);
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "resourceLimits", 14, limits);
  ScrDyn *worker = construct(options);
  assert(worker == NULL);
  assert(strcmp(read_order, "ooy") == 0);
  expect_error_text("Error: young-boom");
}

/* An omitted env copies the environment after the limits are parsed: a
 * stackSizeMb getter that changes a variable starts a worker that reads the
 * changed value. */
static void run_env_after_limits_case(void) {
  getter_calls = 0;
  reset_entry();
  env_write("SCR_WORKER_LIMITS_ENV", "before");
  ScrDyn *options = scr_dyn_new_obj();
  limits_with_getter(options, "stackSizeMb", env_change_thunk);
  expect_started(construct(options));
  assert(getter_calls == 1);
  assert(strcmp(entry_env, "after") == 0);
}

/* An inherited member is read from the prototype chain: an inherited heap
 * limit is refused rather than ignored. */
static void run_inherited_case(void) {
  ScrDyn *prototype = scr_dyn_new_obj();
  scr_dyn_obj_set(prototype, "maxOldGenerationSizeMb", 22, scr_dyn_new_num(64));
  ScrDyn *limits = scr_dyn_new_obj();
  ScrDyn *linked = scr_dyn_set_prototype(limits, prototype);
  assert(linked && !scr_exc_pending());
  scr_dyn_release(linked);
  scr_dyn_release(prototype);
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "resourceLimits", 14, limits);
  ScrDyn *worker = construct(options);
  assert(worker == NULL);
  expect_error_text("Error [ERR_SCRIPTC_WORKER_HEAP_LIMITS]: worker threads share the process heap, "
                    "so resourceLimits.maxOldGenerationSizeMb cannot be enforced");
}

/* A Proxy answers every member through its trap, so the worker starts with
 * the limits the target holds. The numeric stack member is read twice. */
static void run_proxy_case(void) {
  proxy_get_calls = 0;
  reset_entry();
  ScrDyn *target = scr_dyn_new_obj();
  scr_dyn_obj_set(target, "stackSizeMb", 11, scr_dyn_new_num(5));
  ScrDyn *handler = scr_dyn_new_obj();
  scr_dyn_obj_set(handler, "get", 3, getter(proxy_get_thunk));
  ScrDyn *limits = scr_dyn_proxy_new(target, handler);
  assert(limits && !scr_exc_pending());
  scr_dyn_release(target);
  scr_dyn_release(handler);
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "resourceLimits", 14, limits);
  expect_started(construct(options));
  /* Old generation, young generation and codeRange answer undefined once
   * each; the numeric stack member is read twice. */
  assert(proxy_get_calls == 5);
  assert(entry_stack_mb == 5);
}

/* A non-object resourceLimits carries no limits; Node ignores it. */
static void run_non_object_case(void) {
  reset_entry();
  ScrDyn *options = options_with("resourceLimits", scr_dyn_new_num(5));
  expect_started(construct(options));
  assert(entry_stack_mb == 4);
}

/* Node parses resourceLimits before it reads stdout, and stdin and the other
 * later options (stdout here) are read through a refusing accessor, so the
 * limit getter's error is the one the constructor reports. */
static void run_limits_before_stdout_case(void) {
  getter_calls = 0;
  ScrDyn *options = scr_dyn_new_obj();
  limits_with_getter(options, "stackSizeMb", throw_thunk);
  scr_dyn_obj_set_accessor(options, "stdout", 6, getter(number_thunk), NULL);
  ScrDyn *worker = construct(options);
  assert(worker == NULL);
  assert(getter_calls == 1);
  expect_error_text("Error: rl-boom");
}

int main(void) {
  scr_init();
  scr_lib_init(0, NULL);
  /* The proxy case builds a Proxy, so the fixture installs the table a
   * program that can create one installs (scr_dyn_proxy_ops.h). */
  scr_dyn_proxy_install();
  run_argv_property_case();
  run_throwing_getter_case();
  run_stack_getter_case();
  run_changing_getter_case();
  run_second_read_throw_case();
  run_heap_getter_case();
  run_mixed_heap_case();
  run_env_after_limits_case();
  run_inherited_case();
  run_proxy_case();
  run_non_object_case();
  run_limits_before_stdout_case();
  /* The audit runs here: a limits read that kept a value alive past its
   * return fails it. */
  scr_context_cleanup();
  puts("worker options validation checks passed");
  return 0;
}
