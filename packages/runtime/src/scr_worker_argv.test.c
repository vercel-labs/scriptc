/* Regression checks for Worker options.argv conversion. Node builds each
 * process.argv entry with String(), so an entry's own toString runs while the
 * constructor walks the array, and that user code can replace or clear
 * options.argv and drop the array's last reference. The conversion holds its
 * own reference to the array for the whole walk, reads the array's current
 * length on each iteration as the walk did before, and keeps each element
 * alive across its conversion.
 *
 * The same callback can replace the sibling options: options.env,
 * options.name and options.workerData each lose their object's reference to
 * the value they held when it does. Node reads those options only after argv
 * has converted, so the worker uses the replacements. The constructor reads
 * them the same way, after the conversion, and retains every value it reads,
 * so the replaced originals are released without being read and its later
 * use of each replacement stays valid.
 *
 * The runner compiles this file with ASan + UBSan + the RC audit, so a
 * released value is a real free: reading past the replacement is a
 * deterministic use-after-free there, and a conversion that forgets to
 * release what it holds fails the zero-live-heap audit at exit.
 */
#include "scr_runtime.h"
#include "scr_worker.h"

#include <assert.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>

/* The compiled program entry each Worker starts. These checks only reach the
 * constructor's argv conversion, so the entry records the argv the thread
 * received and checks the workerData, thread name and environment the
 * constructor chose, then returns its root as its exit code. */
static const char *const *expected_argv;
static int expected_argc;
static const char *expected_data;
static const char *expected_thread_name;
static const char *expected_env_key;
static const char *expected_env_value;
static atomic_bool entry_done;

/* Whether `s` holds exactly `text`. */
static bool str_is(const ScrStr *s, const char *text) {
  size_t len = strlen(text);
  return s->len == len && !memcmp(s->data, text, len);
}

int sc_worker_entry(uint32_t root) {
  int argc = scr_worker_argc();
  char **argv = scr_worker_argv();
  assert(argc == expected_argc);
  for (int i = 0; i < argc; i++) assert(strcmp(argv[i], expected_argv[i]) == 0);
  if (expected_data) {
    ScrDyn *data = scr_worker_data();
    assert(data && data->kind == SCR_DYN_STR && str_is(data->v.str, expected_data));
    scr_dyn_release(data);
  }
  if (expected_thread_name) {
    ScrDyn *name = scr_worker_thread_name_current();
    assert(name && name->kind == SCR_DYN_STR && str_is(name->v.str, expected_thread_name));
    scr_dyn_release(name);
  }
  if (expected_env_value) {
    const char *value = scr_context_getenv(expected_env_key);
    assert(value && !strcmp(value, expected_env_value));
  }
  atomic_store_explicit(&entry_done, true, memory_order_release);
  return (int)root;
}

/* The options object the active case's callbacks reach. It is borrowed: the
 * case keeps it alive across the constructor call. */
static ScrDyn *case_options;
static int replace_calls;
static int clear_calls;
static int throw_calls;
static int sibling_calls;
static int sibling_throw_calls;
static int redefine_calls;
static int getter_calls;
static int accessor_calls;

/* +1 string value. */
static ScrDyn *dyn_string(const char *text) {
  ScrStr *s = scr_str_new(text, strlen(text));
  ScrDyn *value = scr_dyn_new_str(s);
  scr_str_release(s);
  return value;
}

/* A function value that runs `thunk` when String() reads it. */
static ScrDyn *make_hook(ScrDynThunk thunk) {
  return scr_dyn_new_func(scr_closure_new(NULL, 0), thunk, 0, "()", "toString");
}

/* `options.argv = []`: the array's last reference drops while the walk is
 * converting its first element. */
static ScrDyn *replace_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  replace_calls++;
  scr_dyn_obj_set(case_options, "argv", 4, scr_dyn_new_arr());
  return dyn_string("first");
}

/* `options.argv.length = 0`: the array itself survives but releases every
 * element the walk still has to visit. */
static ScrDyn *clear_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  clear_calls++;
  ScrDyn *array = scr_dyn_obj_get(case_options, "argv", 4);
  assert(array && array->kind == SCR_DYN_ARR);
  ScrStr *key = scr_str_new("length", 6);
  ScrDyn *zero = scr_dyn_new_num(0);
  scr_dyn_key_set(array, key, zero);
  scr_dyn_release(zero);
  scr_str_release(key);
  return dyn_string("first");
}

/* Replaces the array and then throws: the conversion's error exit must
 * release what it holds, and no worker starts. */
static ScrDyn *throw_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  throw_calls++;
  scr_dyn_obj_set(case_options, "argv", 4, scr_dyn_new_arr());
  static const char message[] = "argv conversion failed";
  scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
  return NULL;
}

/* Replaces the sibling options while argv converts, then converts normally:
 * each scr_dyn_obj_set drops the object's reference to the original value, so
 * a constructor that read the originals before the conversion would start the
 * worker with stale values (or, unretained, read freed ones). */
static ScrDyn *sibling_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  sibling_calls++;
  ScrDyn *env = scr_dyn_new_obj();
  scr_dyn_obj_set(env, "SCR_WORKER_SIBLING_ENV", 22, dyn_string("replaced"));
  scr_dyn_obj_set(case_options, "env", 3, env);
  scr_dyn_obj_set(case_options, "name", 4, dyn_string("replaced-name"));
  scr_dyn_obj_set(case_options, "workerData", 10, dyn_string("replaced-data"));
  return dyn_string("first");
}

/* The same replacement followed by a throw: the constructor's error exit must
 * release every value it retained, and no worker starts. */
static ScrDyn *sibling_throw_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  sibling_throw_calls++;
  ScrDyn *env = scr_dyn_new_obj();
  scr_dyn_obj_set(env, "SCR_WORKER_SIBLING_ENV", 22, dyn_string("replaced"));
  scr_dyn_obj_set(case_options, "env", 3, env);
  scr_dyn_obj_set(case_options, "name", 4, dyn_string("replaced-name"));
  scr_dyn_obj_set(case_options, "workerData", 10, dyn_string("replaced-data"));
  static const char message[] = "argv conversion failed";
  scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
  return NULL;
}

/* A getter the constructor must never run: Node reads options.argv once,
 * before the conversion, so a getter installed during it is never called. */
static ScrDyn *getter_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  getter_calls++;
  static const char message[] = "options.argv getter ran";
  scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
  return NULL;
}

/* Redefines options.argv as a throwing getter and adds a property the
 * constructor does not read, then converts normally. */
static ScrDyn *redefine_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  redefine_calls++;
  scr_dyn_obj_set_accessor(case_options, "argv", 4,
                           scr_dyn_new_func(scr_closure_new(NULL, 0), getter_thunk, 0, "()", "get argv"),
                           NULL);
  scr_dyn_obj_set(case_options, "unrelated", 9, dyn_string("added"));
  return dyn_string("first");
}

/* Converts normally and only counts: the case checks that the conversion ran
 * before the constructor refused a sibling accessor. */
static ScrDyn *count_thunk(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  accessor_calls++;
  return dyn_string("first");
}

/* An options object whose argv is `elements[0..count)`; the callback at index
 * `hook` is an object with its own toString, every other element a string.
 * The option object takes the array's only reference. */
static ScrDyn *make_options(size_t count, ScrDynThunk hook, const char *const *plain) {
  ScrDyn *options = scr_dyn_new_obj();
  ScrDyn *argv = scr_dyn_new_arr();
  for (size_t i = 0; i < count; i++) {
    if (i == 0) {
      ScrDyn *element = scr_dyn_new_obj();
      scr_dyn_obj_set(element, "toString", 8, make_hook(hook));
      scr_dyn_arr_push(argv, element);
    } else {
      scr_dyn_arr_push(argv, dyn_string(plain[i - 1]));
    }
  }
  scr_dyn_obj_set(options, "argv", 4, argv);
  return options;
}

/* Starts a worker over `options` and waits for its entry to check the argv
 * the thread received. */
static void start_worker(ScrDyn *options, const char *const *expect) {
  expected_argv = expect;
  expected_argc = 0;
  while (expect[expected_argc]) expected_argc++;
  atomic_store_explicit(&entry_done, false, memory_order_release);
  ScrStr *filename = scr_str_new("worker.js", 9);
  ScrDyn *worker = scr_worker_new(0, filename, options);
  assert(worker && !scr_exc_pending());
  assert(worker->kind == SCR_DYN_HANDLE && worker->v.handle.tag == SCR_DYNH_WORKER);
  scr_dyn_release(worker);
  scr_str_release(filename);
  for (int spin = 0; spin < 100000 && !atomic_load_explicit(&entry_done, memory_order_acquire);
       spin++)
    sched_yield();
  assert(atomic_load_explicit(&entry_done, memory_order_acquire));
}

/* The replacement leaves the original array intact, so every entry still
 * converts: "second" is the element the walk had not reached yet. */
static void run_replace_case(void) {
  static const char *const plain[] = {"second"};
  static const char *const expect[] = {"worker.js", "first", "second", NULL};
  ScrDyn *options = make_options(2, replace_thunk, plain);
  case_options = options;
  start_worker(options, expect);
  scr_dyn_release(options);
  case_options = NULL;
  assert(replace_calls == 1);
}

/* The cleared array releases the element the walk had not reached yet; the
 * walk reads the length on each iteration, so it stops at the array's new end
 * as the previous walk did rather than converting an entry past it. */
static void run_clear_case(void) {
  static const char *const plain[] = {"second"};
  static const char *const expect[] = {"worker.js", "first", NULL};
  ScrDyn *options = make_options(2, clear_thunk, plain);
  case_options = options;
  start_worker(options, expect);
  scr_dyn_release(options);
  case_options = NULL;
  assert(clear_calls == 1);
}

/* A throwing conversion answers NULL with the exception pending and starts no
 * worker; everything the conversion held is released. */
static void run_error_case(void) {
  static const char *const plain[] = {"second"};
  ScrDyn *options = make_options(2, throw_thunk, plain);
  case_options = options;
  ScrStr *filename = scr_str_new("worker.js", 9);
  ScrDyn *worker = scr_worker_new(0, filename, options);
  scr_str_release(filename);
  assert(worker == NULL);
  assert(scr_exc_pending());
  scr_exc_clear();
  scr_dyn_release(options);
  case_options = NULL;
  assert(throw_calls == 1);
}

/* The callback replaces options.env, options.name and options.workerData while
 * argv converts. Node reads those options after the conversion, so the thread
 * runs with the replacements rather than the values the object held when the
 * construction began. */
static void run_sibling_case(void) {
  static const char *const plain[] = {"tail"};
  static const char *const expect[] = {"worker.js", "first", "tail", NULL};
  ScrDyn *options = make_options(2, sibling_thunk, plain);
  ScrDyn *env = scr_dyn_new_obj();
  scr_dyn_obj_set(env, "SCR_WORKER_SIBLING_ENV", 22, dyn_string("kept"));
  scr_dyn_obj_set(options, "env", 3, env);
  scr_dyn_obj_set(options, "name", 4, dyn_string("option-name"));
  scr_dyn_obj_set(options, "workerData", 10, dyn_string("option-data"));
  case_options = options;
  expected_env_key = "SCR_WORKER_SIBLING_ENV";
  expected_env_value = "replaced";
  expected_thread_name = "replaced-name";
  expected_data = "replaced-data";
  start_worker(options, expect);
  expected_env_key = NULL;
  expected_env_value = NULL;
  expected_thread_name = NULL;
  expected_data = NULL;
  scr_dyn_release(options);
  case_options = NULL;
  assert(sibling_calls == 1);
}

/* The same replacements followed by a throw: the constructor answers NULL with
 * the exception pending, starts no worker, and releases everything it
 * retained. */
static void run_sibling_error_case(void) {
  static const char *const plain[] = {"tail"};
  ScrDyn *options = make_options(2, sibling_throw_thunk, plain);
  ScrDyn *env = scr_dyn_new_obj();
  scr_dyn_obj_set(env, "SCR_WORKER_SIBLING_ENV", 22, dyn_string("kept"));
  scr_dyn_obj_set(options, "env", 3, env);
  scr_dyn_obj_set(options, "name", 4, dyn_string("option-name"));
  scr_dyn_obj_set(options, "workerData", 10, dyn_string("option-data"));
  case_options = options;
  ScrStr *filename = scr_str_new("worker.js", 9);
  ScrDyn *worker = scr_worker_new(0, filename, options);
  scr_str_release(filename);
  assert(worker == NULL);
  assert(scr_exc_pending());
  scr_exc_clear();
  scr_dyn_release(options);
  case_options = NULL;
  assert(sibling_throw_calls == 1);
}

/* The callback redefines options.argv as a getter and adds an unrelated
 * property while argv converts. Node never reads options.argv again and
 * ignores a property it does not read, so the worker starts with the argv the
 * conversion produced and the getter never runs. */
static void run_redefine_case(void) {
  static const char *const plain[] = {"tail"};
  static const char *const expect[] = {"worker.js", "first", "tail", NULL};
  ScrDyn *options = make_options(2, redefine_thunk, plain);
  case_options = options;
  start_worker(options, expect);
  scr_dyn_release(options);
  case_options = NULL;
  assert(redefine_calls == 1);
  assert(getter_calls == 0);
}

/* options.env is an accessor before the construction begins. Node converts
 * argv before it reads env, so the entry's toString runs first; the
 * constructor then refuses the accessor without running its getter and
 * starts no worker. */
static void run_sibling_accessor_case(void) {
  static const char *const plain[] = {"tail"};
  ScrDyn *options = make_options(2, count_thunk, plain);
  scr_dyn_obj_set_accessor(options, "env", 3,
                           scr_dyn_new_func(scr_closure_new(NULL, 0), getter_thunk, 0, "()", "get env"), NULL);
  case_options = options;
  ScrStr *filename = scr_str_new("worker.js", 9);
  ScrDyn *worker = scr_worker_new(0, filename, options);
  scr_str_release(filename);
  assert(worker == NULL);
  assert(scr_exc_pending());
  scr_exc_clear();
  scr_dyn_release(options);
  case_options = NULL;
  assert(accessor_calls == 1);
  assert(getter_calls == 0);
}

int main(void) {
  scr_init();
  scr_lib_init(0, NULL);
  run_replace_case();
  run_clear_case();
  run_error_case();
  run_sibling_case();
  run_sibling_error_case();
  run_redefine_case();
  run_sibling_accessor_case();
  /* The audit runs here: a conversion or a construction that kept an array,
   * an element or an option value alive past its return fails it. */
  scr_context_cleanup();
  puts("worker argv conversion checks passed");
  return 0;
}
