/* A DatabaseSync option getter that throws is the whole answer: the exception
 * propagates from the call, no later option is read, and the database never
 * opens. Node reads option members from the object it was given and runs each
 * getter in its own order, so a throw ends the call where it lands:
 *
 *   - the constructor reads open, readOnly, enableForeignKeyConstraints, ...,
 *     timeout right after allowExtension, then the remaining options and
 *     limits, and only then opens the connection;
 *   - function() reads useBigIntArguments, varargs, deterministic and
 *     directOnly before it registers the function;
 *   - aggregate() reads and validates start, step, result, the boolean
 *     options and then inverse;
 *   - prepare(), backup(), applyChangeset() and createSession() read and
 *     validate each of their option members in turn;
 *   - an options Proxy answers the same reads through its get trap, which can
 *     throw like any getter.
 *
 * Each case records the members the getters were asked for and the exception
 * that came out, so a later read or a replaced error shows up as a difference.
 */
#include "scr_runtime.h"
#include "scr_dyn_proxy_ops.h"

#include <stdio.h>
#include <string.h>

static int failures;

/* The members whose getters ran, in order. */
static char reads[32][40];
static int read_count;

static void record(const char *key) {
  if (read_count < (int)(sizeof reads / sizeof reads[0])) {
    snprintf(reads[read_count++], sizeof reads[0], "%s", key);
  }
}

static void reset(void) { read_count = 0; }

static const char *reads_text(void) {
  static char text[1024];
  text[0] = 0;
  for (int i = 0; i < read_count; i++) {
    if (i != 0) strncat(text, ",", sizeof text - strlen(text) - 1);
    strncat(text, reads[i], sizeof text - strlen(text) - 1);
  }
  return text;
}

/* The exception a call left pending, read through the catch binding. */
typedef struct {
  bool threw;
  char type[32];
  char message[128];
} Thrown;

static void copy_member(const ScrDyn *error, const char *key, char *out, size_t size) {
  if (error == NULL) return;
  ScrDyn *value = scr_dyn_obj_read(error, key, strlen(key));
  if (value != NULL && value->kind == SCR_DYN_STR && value->v.str->len < size) {
    memcpy(out, value->v.str->data, value->v.str->len);
    out[value->v.str->len] = 0;
  }
  scr_dyn_release(value);
}

static Thrown take_thrown(void) {
  Thrown out = { false, "", "" };
  if (!scr_exc_pending()) return out;
  ScrCaught *caught = scr_exc_take();
  ScrDyn *error = scr_caught_to_dyn(caught);
  out.threw = true;
  copy_member(error, "name", out.type, sizeof out.type);
  copy_member(error, "message", out.message, sizeof out.message);
  scr_dyn_release(error);
  scr_caught_release(caught);
  return out;
}

static ScrDyn *function_value(ScrDynThunk thunk, const char *name) {
  ScrClosure *closure = scr_closure_new(NULL, 0);
  return scr_dyn_new_func(closure, thunk, 1, "native:test", name);
}

/* Adds an accessor property whose getter is `thunk`. */
static void add_getter(ScrDyn *object, const char *key, ScrDynThunk thunk) {
  scr_dyn_obj_set_accessor(object, key, strlen(key), function_value(thunk, key), NULL);
}

static ScrDyn *string_value(const char *text) {
  ScrStr *string = scr_str_new(text, strlen(text));
  ScrDyn *value = scr_dyn_new_str(string);
  scr_str_release(string);
  return value;
}

static ScrDyn *throw_error(const char *message) {
  scr_throw_error_msg(SCR_ERR_ERROR, message, strlen(message));
  return NULL;
}

/* ── the option getters ─────────────────────────────────────────────── */

static ScrDyn *get_open(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("open");
  return throw_error("OPEN_THREW");
}

static ScrDyn *get_read_only_false(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("readOnly");
  return scr_dyn_new_bool(false);
}

static ScrDyn *get_read_only_text(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("readOnly");
  return string_value("yes");
}

static ScrDyn *get_foreign_keys(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("enableForeignKeyConstraints");
  return scr_dyn_new_bool(true);
}

static ScrDyn *get_foreign_keys_throw(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("enableForeignKeyConstraints");
  return throw_error("FK_THREW");
}

static ScrDyn *get_deterministic(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("deterministic");
  return throw_error("DET_THREW");
}

static ScrDyn *get_use_big_int_arguments(ScrClosure *closure, ScrDyn *const *args,
                                         size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("useBigIntArguments");
  return throw_error("AGG_THREW");
}

static ScrDyn *get_varargs(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("varargs");
  return scr_dyn_new_bool(false);
}

static ScrDyn *get_direct_only(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("directOnly");
  return scr_dyn_new_bool(true);
}

static ScrDyn *user_function(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_dyn_retain(scr_dyn_undefined());
}

/* aggregate(): a throwing start, and the members Node reads in order. */
static ScrDyn *get_start_throws(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("start");
  return throw_error("START_THREW");
}

static ScrDyn *get_start_value(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("start");
  return scr_dyn_new_num(0);
}

static ScrDyn *get_step_function(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("step");
  return function_value(user_function, "step");
}

static ScrDyn *get_result_throws(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("result");
  return throw_error("RESULT_THREW");
}

static ScrDyn *get_inverse_function(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("inverse");
  return function_value(user_function, "inverse");
}

/* The constructor reads timeout right after allowExtension. */
static ScrDyn *get_timeout_throws(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("timeout");
  return throw_error("TIMEOUT_THREW");
}

static ScrDyn *get_read_big_ints(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("readBigInts");
  return scr_dyn_new_bool(true);
}

/* db.prepare() reads returnArrays before the other three options. */
static ScrDyn *get_return_arrays_throws(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("returnArrays");
  return throw_error("PREP_THREW");
}

/* db.createSession() reads table before db. */
static ScrDyn *get_table_throws(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("table");
  return throw_error("SESSION_THREW");
}

static ScrDyn *get_db_name(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("db");
  return string_value("main");
}

/* sqlite.backup() reads rate before source. */
static ScrDyn *get_rate_throws(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("rate");
  return throw_error("RATE_THREW");
}

static ScrDyn *get_source_name(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("source");
  return string_value("main");
}

/* db.applyChangeset() reads onConflict before filter. */
static ScrDyn *get_on_conflict_throws(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("onConflict");
  return throw_error("APPLY_THREW");
}

static ScrDyn *get_filter_function(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  record("filter");
  return function_value(user_function, "filter");
}

/* ── cases ──────────────────────────────────────────────────────────── */

/* new DatabaseSync(":memory:", { get open() { throw … }, get readOnly() { … } }) */
static void constructor_open_throws(void) {
  reset();
  ScrDyn *path = string_value(":memory:");
  ScrDyn *options = scr_dyn_new_obj();
  add_getter(options, "open", get_open);
  add_getter(options, "readOnly", get_read_only_false);
  ScrDyn *db = scr_sqlite_db_new(path, options);
  Thrown thrown = take_thrown();
  printf("constructor open-throw db=%s threw=%d type=%s message=%s reads=%s\n",
         db != NULL ? "open" : "none", thrown.threw ? 1 : 0, thrown.type, thrown.message,
         reads_text());
  if (db != NULL || !thrown.threw || strcmp(thrown.message, "OPEN_THREW") != 0 ||
      strcmp(reads_text(), "open") != 0) {
    failures++;
  }
  scr_dyn_release(db);
  scr_dyn_release(options);
  scr_dyn_release(path);
}

/* A present non-boolean still answers Node's ERR_INVALID_ARG_TYPE, and the
 * option after it is not read. */
static void constructor_non_boolean(void) {
  reset();
  ScrDyn *path = string_value(":memory:");
  ScrDyn *options = scr_dyn_new_obj();
  add_getter(options, "readOnly", get_read_only_text);
  add_getter(options, "enableForeignKeyConstraints", get_foreign_keys);
  ScrDyn *db = scr_sqlite_db_new(path, options);
  Thrown thrown = take_thrown();
  printf("constructor readOnly non-boolean db=%s threw=%d type=%s message=%s reads=%s\n",
         db != NULL ? "open" : "none", thrown.threw ? 1 : 0, thrown.type, thrown.message,
         reads_text());
  if (db != NULL || !thrown.threw ||
      strcmp(thrown.message, "The \"options.readOnly\" argument must be a boolean.") != 0 ||
      strcmp(reads_text(), "readOnly") != 0) {
    failures++;
  }
  scr_dyn_release(db);
  scr_dyn_release(options);
  scr_dyn_release(path);
}

static ScrDyn *open_memory(void) {
  ScrDyn *path = string_value(":memory:");
  ScrDyn *db = scr_sqlite_db_new(path, scr_dyn_undefined());
  scr_dyn_release(path);
  return db;
}

/* db.function("foo", { get deterministic() { throw … }, get directOnly() { … } }, fn) */
static void function_deterministic_throws(void) {
  reset();
  ScrDyn *db = open_memory();
  if (db == NULL) {
    printf("function deterministic-throw database did not open\n");
    failures++;
    return;
  }
  ScrDyn *name = string_value("foo");
  ScrDyn *options = scr_dyn_new_obj();
  add_getter(options, "deterministic", get_deterministic);
  add_getter(options, "directOnly", get_direct_only);
  ScrDyn *fn = function_value(user_function, "foo");
  ScrDyn *args[] = {name, options, fn};
  ScrDyn *answer = scr_dyn_invoke(db, "function", args, 3, "function");
  Thrown thrown = take_thrown();
  printf("function deterministic-throw answer=%s threw=%d type=%s message=%s reads=%s\n",
         answer != NULL ? "value" : "none", thrown.threw ? 1 : 0, thrown.type, thrown.message,
         reads_text());
  if (answer != NULL || !thrown.threw || strcmp(thrown.message, "DET_THREW") != 0 ||
      strcmp(reads_text(), "deterministic") != 0) {
    failures++;
  }
  scr_dyn_release(answer);
  scr_dyn_release(fn);
  scr_dyn_release(options);
  scr_dyn_release(name);
  scr_dyn_release(db);
}

/* A getter that throws later in the constructor stops the remaining option
 * reads and the connection open. */
static void constructor_late_throw(void) {
  reset();
  ScrDyn *path = string_value(":memory:");
  ScrDyn *options = scr_dyn_new_obj();
  add_getter(options, "readOnly", get_read_only_false);
  add_getter(options, "enableForeignKeyConstraints", get_foreign_keys_throw);
  ScrDyn *db = scr_sqlite_db_new(path, options);
  Thrown thrown = take_thrown();
  printf("constructor late-throw db=%s threw=%d type=%s message=%s reads=%s\n",
         db != NULL ? "open" : "none", thrown.threw ? 1 : 0, thrown.type, thrown.message,
         reads_text());
  if (db != NULL || !thrown.threw || strcmp(thrown.message, "FK_THREW") != 0 ||
      strcmp(reads_text(), "readOnly,enableForeignKeyConstraints") != 0) {
    failures++;
  }
  scr_dyn_release(db);
  scr_dyn_release(options);
  scr_dyn_release(path);
}

/* The `get` trap of an options proxy: records the key it was asked for, then
 * throws. */
static ScrDyn *proxy_get_trap(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  if (argc > 1 && args[1] != NULL && args[1]->kind == SCR_DYN_STR) {
    char key[40];
    size_t len = args[1]->v.str->len;
    if (len < sizeof key) {
      memcpy(key, args[1]->v.str->data, len);
      key[len] = 0;
      record(key);
    }
  }
  return throw_error("PROXY_THREW");
}

/* new DatabaseSync(":memory:", new Proxy({}, { get() { throw … } })) */
static void constructor_proxy_trap_throws(void) {
  reset();
  ScrDyn *path = string_value(":memory:");
  ScrDyn *target = scr_dyn_new_obj();
  ScrDyn *handler = scr_dyn_new_obj();
  scr_dyn_obj_set(handler, "get", 3, function_value(proxy_get_trap, "get"));
  ScrDyn *options = scr_dyn_proxy_new(target, handler);
  scr_dyn_release(handler);
  scr_dyn_release(target);
  ScrDyn *db = options != NULL ? scr_sqlite_db_new(path, options) : NULL;
  Thrown thrown = take_thrown();
  printf("constructor proxy-throw db=%s threw=%d type=%s message=%s reads=%s\n",
         db != NULL ? "open" : "none", thrown.threw ? 1 : 0, thrown.type, thrown.message,
         reads_text());
  if (db != NULL || !thrown.threw || strcmp(thrown.message, "PROXY_THREW") != 0 ||
      strcmp(reads_text(), "open") != 0) {
    failures++;
  }
  scr_dyn_release(db);
  scr_dyn_release(options);
  scr_dyn_release(path);
}

/* db.aggregate("bar", { start, step, get useBigIntArguments() { throw … }, … }) */
static void aggregate_option_throws(void) {
  reset();
  ScrDyn *db = open_memory();
  if (db == NULL) {
    printf("aggregate option-throw database did not open\n");
    failures++;
    return;
  }
  ScrDyn *name = string_value("bar");
  ScrDyn *step = function_value(user_function, "step");
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "start", 5, scr_dyn_new_num(0));
  scr_dyn_obj_set(options, "step", 4, scr_dyn_retain(step));
  add_getter(options, "useBigIntArguments", get_use_big_int_arguments);
  add_getter(options, "varargs", get_varargs);
  ScrDyn *args[] = {name, options};
  ScrDyn *answer = scr_dyn_invoke(db, "aggregate", args, 2, "aggregate");
  Thrown thrown = take_thrown();
  printf("aggregate option-throw answer=%s threw=%d type=%s message=%s reads=%s\n",
         answer != NULL ? "value" : "none", thrown.threw ? 1 : 0, thrown.type, thrown.message,
         reads_text());
  if (answer != NULL || !thrown.threw || strcmp(thrown.message, "AGG_THREW") != 0 ||
      strcmp(reads_text(), "useBigIntArguments") != 0) {
    failures++;
  }
  scr_dyn_release(answer);
  scr_dyn_release(options);
  scr_dyn_release(step);
  scr_dyn_release(name);
  scr_dyn_release(db);
}

/* db.aggregate("bar", { get start() { throw … }, get step() { … },
 * get inverse() { … } }): the start getter ends the read, so step and inverse
 * are never asked for. */
static void aggregate_start_throws_early(void) {
  reset();
  ScrDyn *db = open_memory();
  if (db == NULL) {
    printf("aggregate start-throw database did not open\n");
    failures++;
    return;
  }
  ScrDyn *name = string_value("bar");
  ScrDyn *options = scr_dyn_new_obj();
  add_getter(options, "start", get_start_throws);
  add_getter(options, "step", get_step_function);
  add_getter(options, "inverse", get_inverse_function);
  ScrDyn *args[] = {name, options};
  ScrDyn *answer = scr_dyn_invoke(db, "aggregate", args, 2, "aggregate");
  Thrown thrown = take_thrown();
  printf("aggregate start-throw answer=%s threw=%d type=%s message=%s reads=%s\n",
         answer != NULL ? "value" : "none", thrown.threw ? 1 : 0, thrown.type, thrown.message,
         reads_text());
  if (answer != NULL || !thrown.threw || strcmp(thrown.message, "START_THREW") != 0 ||
      strcmp(reads_text(), "start") != 0) {
    failures++;
  }
  scr_dyn_release(answer);
  scr_dyn_release(options);
  scr_dyn_release(name);
  scr_dyn_release(db);
}

/* A result getter that throws ends the read before the boolean options and the
 * inverse getter. */
static void aggregate_result_throws(void) {
  reset();
  ScrDyn *db = open_memory();
  if (db == NULL) {
    printf("aggregate result-throw database did not open\n");
    failures++;
    return;
  }
  ScrDyn *name = string_value("baz");
  ScrDyn *options = scr_dyn_new_obj();
  add_getter(options, "start", get_start_value);
  add_getter(options, "step", get_step_function);
  add_getter(options, "result", get_result_throws);
  add_getter(options, "varargs", get_varargs);
  add_getter(options, "inverse", get_inverse_function);
  ScrDyn *args[] = {name, options};
  ScrDyn *answer = scr_dyn_invoke(db, "aggregate", args, 2, "aggregate");
  Thrown thrown = take_thrown();
  printf("aggregate result-throw answer=%s threw=%d type=%s message=%s reads=%s\n",
         answer != NULL ? "value" : "none", thrown.threw ? 1 : 0, thrown.type, thrown.message,
         reads_text());
  if (answer != NULL || !thrown.threw || strcmp(thrown.message, "RESULT_THREW") != 0 ||
      strcmp(reads_text(), "start,step,result") != 0) {
    failures++;
  }
  scr_dyn_release(answer);
  scr_dyn_release(options);
  scr_dyn_release(name);
  scr_dyn_release(db);
}

/* A throwing timeout getter stops construction before readBigInts is read. */
static void constructor_timeout_throws(void) {
  reset();
  ScrDyn *path = string_value(":memory:");
  ScrDyn *options = scr_dyn_new_obj();
  add_getter(options, "timeout", get_timeout_throws);
  add_getter(options, "readBigInts", get_read_big_ints);
  ScrDyn *db = scr_sqlite_db_new(path, options);
  Thrown thrown = take_thrown();
  printf("constructor timeout-throw db=%s threw=%d type=%s message=%s reads=%s\n",
         db != NULL ? "open" : "none", thrown.threw ? 1 : 0, thrown.type, thrown.message,
         reads_text());
  if (db != NULL || !thrown.threw || strcmp(thrown.message, "TIMEOUT_THREW") != 0 ||
      strcmp(reads_text(), "timeout") != 0) {
    failures++;
  }
  scr_dyn_release(db);
  scr_dyn_release(options);
  scr_dyn_release(path);
}

/* db.prepare(sql, { get returnArrays() { throw … }, get readBigInts() { … } })
 * ends at the throwing getter and prepares no statement. */
static void prepare_return_arrays_throws(void) {
  reset();
  ScrDyn *db = open_memory();
  if (db == NULL) {
    printf("prepare returnArrays-throw database did not open\n");
    failures++;
    return;
  }
  ScrDyn *sql = string_value("SELECT 1");
  ScrDyn *options = scr_dyn_new_obj();
  add_getter(options, "returnArrays", get_return_arrays_throws);
  add_getter(options, "readBigInts", get_read_big_ints);
  ScrDyn *args[] = {sql, options};
  ScrDyn *answer = scr_dyn_invoke(db, "prepare", args, 2, "prepare");
  Thrown thrown = take_thrown();
  printf("prepare returnArrays-throw answer=%s threw=%d type=%s message=%s reads=%s\n",
         answer != NULL ? "value" : "none", thrown.threw ? 1 : 0, thrown.type, thrown.message,
         reads_text());
  if (answer != NULL || !thrown.threw || strcmp(thrown.message, "PREP_THREW") != 0 ||
      strcmp(reads_text(), "returnArrays") != 0) {
    failures++;
  }
  scr_dyn_release(answer);
  scr_dyn_release(options);
  scr_dyn_release(sql);
  scr_dyn_release(db);
}

/* A throwing table getter stops createSession before the db getter is read. */
static void create_session_table_throws(void) {
  reset();
  ScrDyn *db = open_memory();
  if (db == NULL) {
    printf("createSession table-throw database did not open\n");
    failures++;
    return;
  }
  ScrDyn *options = scr_dyn_new_obj();
  add_getter(options, "table", get_table_throws);
  add_getter(options, "db", get_db_name);
  ScrDyn *args[] = {options};
  ScrDyn *answer = scr_dyn_invoke(db, "createSession", args, 1, "createSession");
  Thrown thrown = take_thrown();
  printf("createSession table-throw answer=%s threw=%d type=%s message=%s reads=%s\n",
         answer != NULL ? "value" : "none", thrown.threw ? 1 : 0, thrown.type, thrown.message,
         reads_text());
  if (answer != NULL || !thrown.threw || strcmp(thrown.message, "SESSION_THREW") != 0 ||
      strcmp(reads_text(), "table") != 0) {
    failures++;
  }
  scr_dyn_release(answer);
  scr_dyn_release(options);
  scr_dyn_release(db);
}

/* A throwing rate getter stops backup before the source getter is read. The
 * destination is an in-memory database, so a build that reads past the throw
 * and opens it touches no file. */
static void backup_rate_throws(void) {
  reset();
  ScrDyn *db = open_memory();
  if (db == NULL) {
    printf("backup rate-throw database did not open\n");
    failures++;
    return;
  }
  ScrDyn *path = string_value(":memory:");
  ScrDyn *options = scr_dyn_new_obj();
  add_getter(options, "rate", get_rate_throws);
  add_getter(options, "source", get_source_name);
  ScrDyn *answer = scr_sqlite_backup(db, path, options);
  Thrown thrown = take_thrown();
  printf("backup rate-throw answer=%s threw=%d type=%s message=%s reads=%s\n",
         answer != NULL ? "value" : "none", thrown.threw ? 1 : 0, thrown.type, thrown.message,
         reads_text());
  if (answer != NULL || !thrown.threw || strcmp(thrown.message, "RATE_THREW") != 0 ||
      strcmp(reads_text(), "rate") != 0) {
    failures++;
  }
  scr_dyn_release(answer);
  scr_dyn_release(options);
  scr_dyn_release(path);
  scr_dyn_release(db);
}

/* A throwing onConflict getter stops applyChangeset before the filter getter. */
static void apply_changeset_on_conflict_throws(void) {
  reset();
  ScrDyn *db = open_memory();
  if (db == NULL) {
    printf("applyChangeset onConflict-throw database did not open\n");
    failures++;
    return;
  }
  ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, 0);
  ScrDyn *changeset = scr_dyn_new_bytes(bytes);
  scr_bytes_release(bytes);
  ScrDyn *options = scr_dyn_new_obj();
  add_getter(options, "onConflict", get_on_conflict_throws);
  add_getter(options, "filter", get_filter_function);
  ScrDyn *args[] = {changeset, options};
  ScrDyn *answer = scr_dyn_invoke(db, "applyChangeset", args, 2, "applyChangeset");
  Thrown thrown = take_thrown();
  printf("applyChangeset onConflict-throw answer=%s threw=%d type=%s message=%s reads=%s\n",
         answer != NULL ? "value" : "none", thrown.threw ? 1 : 0, thrown.type, thrown.message,
         reads_text());
  if (answer != NULL || !thrown.threw || strcmp(thrown.message, "APPLY_THREW") != 0 ||
      strcmp(reads_text(), "onConflict") != 0) {
    failures++;
  }
  scr_dyn_release(answer);
  scr_dyn_release(options);
  scr_dyn_release(changeset);
  scr_dyn_release(db);
}

int main(void) {
  scr_dyn_proxy_install();
  constructor_open_throws();
  constructor_non_boolean();
  constructor_late_throw();
  constructor_proxy_trap_throws();
  constructor_timeout_throws();
  function_deterministic_throws();
  aggregate_option_throws();
  aggregate_start_throws_early();
  aggregate_result_throws();
  prepare_return_arrays_throws();
  create_session_table_throws();
  backup_rate_throws();
  apply_changeset_on_conflict_throws();
  if (failures != 0) {
    printf("sqlite option getter abort: %d failure(s)\n", failures);
    return 1;
  }
  printf("sqlite option getter abort checks passed\n");
  return 0;
}
