/* Primitive wrapper objects: `new String(s)`, `new Number(n)`,
 * `new Boolean(b)` and ToObject of a primitive (`Object(p)`).
 *
 * A wrapper is an ordinary dictionary-mode object (SCR_DYN_OBJ). Its
 * prototype is this unit's String, Number or Boolean prototype object, and
 * its [[PrimitiveValue]] internal slot rides the object's source identity
 * (scr_dyn_new_obj_with_identity): a ScrJsWrapperSlot that only this unit's
 * accessor recognizes (scr_dyn_obj_source_cast), so no shared structure or
 * branch changes and a program that never creates a wrapper links nothing
 * of this unit. A String wrapper owns its index properties (non-writable,
 * enumerable, non-configurable) and `length` (non-writable, non-enumerable,
 * non-configurable), as Node's String exotic objects do.
 *
 * Every generic dynamic operation already handles that shape: ToPrimitive
 * finds valueOf and toString on the prototype, property reads and writes
 * honor the attributes, key listing orders the indices first, identity is
 * the object's, typeof answers "object" and ToBoolean true. The prototype
 * methods read the slot (thisStringValue, thisNumberValue,
 * thisBooleanValue) or, for the other String methods, apply ToString to the
 * receiver and call the method on the primitive. */
#include "scr_runtime.h"
#include "scr_message.h" /* the message format's wrapper half */

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum {
  SCR_JS_WRAPPER_STRING = 0,
  SCR_JS_WRAPPER_NUMBER = 1,
  SCR_JS_WRAPPER_BOOLEAN = 2,
<<<<<<< HEAD
  /* napi_coerce_to_object boxes these two kinds too, as Node does. */
  SCR_JS_WRAPPER_BIGINT = 3,
  SCR_JS_WRAPPER_SYMBOL = 4,
  SCR_JS_WRAPPER_KINDS = 5,
};

static const char *const scr_js_wrapper_names[SCR_JS_WRAPPER_KINDS] = { "String", "Number",
                                                                       "Boolean", "BigInt",
                                                                       "Symbol" };
=======
  SCR_JS_WRAPPER_BIGINT = 3,
  SCR_JS_WRAPPER_SYMBOL = 4,
};

#define SCR_JS_WRAPPER_KINDS 5

static const char *const scr_js_wrapper_names[SCR_JS_WRAPPER_KINDS] = {
  "String", "Number", "Boolean", "BigInt", "Symbol" };

static const ScrDynKind scr_js_wrapper_primitive_kinds[SCR_JS_WRAPPER_KINDS] = {
  SCR_DYN_STR, SCR_DYN_NUM, SCR_DYN_BOOL, SCR_DYN_BIGINT, SCR_DYN_SYMBOL };

static ScrDyn *const scr_js_wrapper_no_constructors[SCR_JS_WRAPPER_KINDS] = {
  NULL, NULL, NULL, NULL, NULL };
>>>>>>> pr-5317

typedef struct ScrJsWrapperSlot {
  size_t rc;
  int kind;
  ScrDyn *primitive; /* owned */
  ScrDyn *object;    /* borrowed: the wrapper that owns this slot */
} ScrJsWrapperSlot;

<<<<<<< HEAD
static SCR_TL ScrDyn *scr_js_wrapper_prototypes[SCR_JS_WRAPPER_KINDS];
/* Seeded per thread, like the prototypes themselves: a worker that boxes a
 * primitive before reading X.prototype must still seed its own prototype's
 * constructor when the read comes. */
static SCR_TL bool scr_js_wrapper_protos_seeded[SCR_JS_WRAPPER_KINDS];
=======
static void scr_js_wrapper_install_consumers(void);

/* Node's DataCloneError for a Symbol wrapper: structured clone and messages
 * cannot carry one. */
static void scr_js_wrapper_symbol_clone_error(void) {
  static const char message[] = "[object Symbol] could not be cloned.";
  scr_throw_domex("DataCloneError", message);
}

static SCR_TL ScrDyn *scr_js_wrapper_prototypes[SCR_JS_WRAPPER_KINDS];
static SCR_TL ScrDyn *scr_js_wrapper_constructors[SCR_JS_WRAPPER_KINDS];
>>>>>>> pr-5317
static SCR_TL bool scr_js_wrapper_cleanup_registered;
/* The interned Boolean.prototype.valueOf (0) and toString (1) values read
 * as functions in a JavaScript source. */
static SCR_TL ScrDyn *scr_js_wrapper_boolean_methods[2];

static void *scr_js_wrapper_slot_retain(void *p) {
  ((ScrJsWrapperSlot *)p)->rc++;
  return p;
}

/* The source-identity accessor: `false` releases one reference (the
 * object's release protocol); `true` asks for the object view, which is the
 * wrapper itself (+1). Its address is the wrapper brand. */
static ScrDyn *scr_js_wrapper_slot_access(void *p, bool materialize) {
  ScrJsWrapperSlot *slot = p;
  if (materialize) return scr_dyn_retain(slot->object);
  if (--slot->rc == 0) {
    scr_dyn_release(slot->primitive);
    free(slot);
  }
  return NULL;
}

/* The wrapper slot of `d` (+1 reference), or NULL when `d` is not a
 * wrapper. */
static ScrJsWrapperSlot *scr_js_wrapper_slot_of(const ScrDyn *d) {
  return scr_dyn_obj_source_cast(d, scr_js_wrapper_slot_access, scr_js_wrapper_slot_retain);
}

static void scr_js_wrapper_slot_drop(ScrJsWrapperSlot *slot) {
  if (slot) scr_js_wrapper_slot_access(slot, false);
}

static void scr_js_wrapper_cleanup(void) {
  for (int i = 0; i < SCR_JS_WRAPPER_KINDS; i++) {
    ScrDyn *prototype = scr_js_wrapper_prototypes[i];
    scr_js_wrapper_prototypes[i] = NULL;
    scr_dyn_release(prototype);
    ScrDyn *constructor = scr_js_wrapper_constructors[i];
    scr_js_wrapper_constructors[i] = NULL;
    scr_dyn_release(constructor);
  }
  for (int i = 0; i < 2; i++) {
    ScrDyn *method = scr_js_wrapper_boolean_methods[i];
    scr_js_wrapper_boolean_methods[i] = NULL;
    scr_dyn_release(method);
  }
}

static void scr_js_wrapper_register_cleanup(void) {
  if (scr_js_wrapper_cleanup_registered) return;
  scr_atexit(scr_js_wrapper_cleanup);
  scr_js_wrapper_cleanup_registered = true;
}

static void scr_js_wrapper_type_error(const char *method, int kind) {
  ScrJsonBuf text;
  scr_jb_init(&text);
  scr_jb_puts(&text, scr_js_wrapper_names[kind]);
  scr_jb_puts(&text, ".prototype");
  scr_jb_puts(&text, method[0] == '[' ? " " : ".");
  scr_jb_puts(&text, method);
<<<<<<< HEAD
  scr_jb_puts(&text, " requires that 'this' be a");
  const char *article = kind == SCR_JS_WRAPPER_STRING   ? " String"
                        : kind == SCR_JS_WRAPPER_NUMBER ? " Number"
                        : kind == SCR_JS_WRAPPER_BOOLEAN ? " Boolean"
                        : kind == SCR_JS_WRAPPER_BIGINT ? " BigInt"
                                                        : " Symbol";
  scr_jb_puts(&text, article);
=======
  scr_jb_puts(&text, " requires that 'this' be a ");
  scr_jb_puts(&text, scr_js_wrapper_names[kind]);
>>>>>>> pr-5317
  ScrStr *message = scr_jb_finish(&text);
  scr_throw_error_msg(SCR_ERR_TYPE, message->data, message->len);
  scr_str_release(message);
}

/* thisStringValue / thisNumberValue / thisBooleanValue: the primitive of
 * `self` (+1) when it is that primitive or a wrapper of that kind, else
 * Node's TypeError naming `method` and NULL. */
static ScrDyn *scr_js_wrapper_this_value(const ScrDyn *self, int kind, const char *method) {
<<<<<<< HEAD
  ScrDynKind want = kind == SCR_JS_WRAPPER_STRING   ? SCR_DYN_STR
                    : kind == SCR_JS_WRAPPER_NUMBER ? SCR_DYN_NUM
                    : kind == SCR_JS_WRAPPER_BOOLEAN ? SCR_DYN_BOOL
                    : kind == SCR_JS_WRAPPER_BIGINT ? SCR_DYN_BIGINT
                                                     : SCR_DYN_SYMBOL;
=======
  ScrDynKind want = scr_js_wrapper_primitive_kinds[kind];
>>>>>>> pr-5317
  if (self->kind == want) return scr_dyn_retain((ScrDyn *)self);
  ScrJsWrapperSlot *slot = scr_js_wrapper_slot_of(self);
  if (slot && slot->kind == kind) {
    ScrDyn *primitive = scr_dyn_retain(slot->primitive);
    scr_js_wrapper_slot_drop(slot);
    return primitive;
  }
  scr_js_wrapper_slot_drop(slot);
  scr_js_wrapper_type_error(method, kind);
  return NULL;
}

/* The ToIntegerOrInfinity-style numeric argument `i` (undefined when
 * absent); false with the conversion's exception pending. */
static bool scr_js_wrapper_number_arg(ScrDyn *const *args, size_t argc, size_t i, double *out,
                                      bool *present) {
  *present = i < argc && args[i]->kind != SCR_DYN_UNDEF;
  *out = 0;
  if (!*present) return true;
  return scr_dyn_number_coerce_js(args[i], out);
}

static ScrDyn *scr_js_wrapper_string_result(ScrStr *text) {
  if (!text) return NULL;
  ScrDyn *out = scr_dyn_new_str(text);
  scr_str_release(text);
  return out;
}

/* Method `method` of kind `kind` applied to its primitive receiver.
 * valueOf and String's toString answer the primitive; Number's methods
 * format through the runtime's number formatters; Boolean's toString
 * spells the value. The String methods the dynamic dispatch implements
 * (at, slice, indexOf, lastIndexOf, includes) run there; any other String
 * method called through its function value (`String.prototype.trim.call`,
 * a method value stored and called later) refuses, because the compiler
 * lowers those calls itself at their call sites. */
static ScrDyn *scr_js_wrapper_apply(int kind, const char *method, ScrDyn *primitive,
                                    ScrDyn *const *args, size_t argc) {
  if (strcmp(method, "valueOf") == 0) return scr_dyn_retain(primitive);
<<<<<<< HEAD
  if (kind == SCR_JS_WRAPPER_BIGINT) {
    /* BigInt.prototype.toString(radix = 10); toLocaleString is the same
     * decimal text. */
    if (strcmp(method, "toString") == 0) {
      double radix = argc > 0 ? 10 : 10;
      if (argc > 0 && !scr_dyn_number_coerce_js(args[0], &radix)) return NULL;
      return scr_js_wrapper_string_result(scr_bigint_to_string(primitive->v.bigint, radix));
    }
    if (strcmp(method, "toLocaleString") == 0)
      return scr_js_wrapper_string_result(scr_bigint_to_string(primitive->v.bigint, 10));
    return NULL;
  }
  if (kind == SCR_JS_WRAPPER_SYMBOL) {
    if (strcmp(method, "toString") == 0)
      return scr_js_wrapper_string_result(primitive->v.symbol.render(primitive->v.symbol.value));
    return NULL;
=======
  if (kind == SCR_JS_WRAPPER_SYMBOL) {
    if (strcmp(method, "toString") == 0)
      return scr_js_wrapper_string_result(primitive->v.symbol.render(primitive->v.symbol.value));
  }
  if (kind == SCR_JS_WRAPPER_BIGINT && strcmp(method, "toString") == 0) {
    double radix = 10;
    if (argc > 0 && args[0]->kind != SCR_DYN_UNDEF && !scr_dyn_number_coerce_js(args[0], &radix))
      return NULL;
    return scr_js_wrapper_string_result(scr_bigint_to_string(primitive->v.bigint, radix));
>>>>>>> pr-5317
  }
  if (kind == SCR_JS_WRAPPER_BOOLEAN) {
    const char *text = primitive->v.b ? "true" : "false";
    return scr_js_wrapper_string_result(scr_str_new(text, strlen(text)));
  }
  if (kind == SCR_JS_WRAPPER_NUMBER) {
    double x = primitive->v.num, digits;
    bool present;
    if (strcmp(method, "toString") == 0)
      return scr_js_wrapper_string_result(
          scr_num_to_string_radix(x, argc > 0 ? args[0] : scr_dyn_undefined()));
    if (!scr_js_wrapper_number_arg(args, argc, 0, &digits, &present)) return NULL;
    if (strcmp(method, "toFixed") == 0) {
      ScrStr *text = scr_num_to_fixed(x, digits);
      if (scr_exc_pending()) { scr_str_release(text); return NULL; }
      return scr_js_wrapper_string_result(text);
    }
    if (strcmp(method, "toPrecision") == 0) {
      ScrStr *text = scr_num_to_precision(x, digits, present);
      if (scr_exc_pending()) { scr_str_release(text); return NULL; }
      return scr_js_wrapper_string_result(text);
    }
    if (strcmp(method, "toExponential") == 0) {
      ScrStr *text = present ? scr_num_to_exponential_digits(x, digits) : scr_num_to_exponential(x);
      if (scr_exc_pending()) { scr_str_release(text); return NULL; }
      return scr_js_wrapper_string_result(text);
    }
  } else if (strcmp(method, "toString") == 0) {
    return scr_dyn_retain(primitive);
  } else if (strcmp(method, "at") == 0 || strcmp(method, "slice") == 0 ||
             strcmp(method, "indexOf") == 0 || strcmp(method, "lastIndexOf") == 0 ||
             strcmp(method, "includes") == 0) {
    /* The generic string algorithm lives in the untyped-invoke unit, which
     * links only for programs that call through values: reach it through
     * its hook, and refuse in our own voice when it is absent. */
    if (scr_dyn_invoke_fn) return scr_dyn_invoke_fn(primitive, method, args, argc, method);
  }
  ScrJsonBuf text;
  scr_jb_init(&text);
  scr_jb_puts(&text, scr_js_wrapper_names[kind]);
  scr_jb_puts(&text, ".prototype.");
  scr_jb_puts(&text, method);
  scr_jb_puts(&text, " on a primitive wrapper object is not supported yet");
  ScrStr *message = scr_jb_finish(&text);
  scr_throw_error_msg_code(SCR_ERR_ERROR, message->data, message->len, "SC2020");
  scr_str_release(message);
  return NULL;
}

/* A prototype method: caps[0] holds the method name (a dyn string) and
 * caps[1] the kind (a dyn number). valueOf, and toString of Number and
 * Boolean and String, read the slot; Number's other methods run on
 * thisNumberValue; String's other methods run on ToString of a receiver
 * that is neither null nor undefined. Each then calls the method on the
 * primitive through the ordinary dynamic dispatch. */
static ScrDyn *scr_js_wrapper_method(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrDyn *name = scr_box_get_ref(clo->caps[0]); /* +1 */
  ScrDyn *kind_box = scr_box_get_ref(clo->caps[1]);
  int kind = (int)kind_box->v.num;
  scr_dyn_release(kind_box);
  const char *method = name->v.str->data;
  ScrDyn *self = scr_dyn_this_get(); /* +1 */
  ScrDyn *primitive = NULL;
  bool slot_method = kind != SCR_JS_WRAPPER_STRING || strcmp(method, "valueOf") == 0 ||
                     strcmp(method, "toString") == 0;
  if (slot_method) {
    primitive = scr_js_wrapper_this_value(self, kind, method);
  } else if (self->kind == SCR_DYN_UNDEF || self->kind == SCR_DYN_NULL) {
    ScrJsonBuf text;
    scr_jb_init(&text);
    scr_jb_puts(&text, "String.prototype.");
    scr_jb_puts(&text, method);
    scr_jb_puts(&text, " called on null or undefined");
    ScrStr *message = scr_jb_finish(&text);
    scr_throw_error_msg(SCR_ERR_TYPE, message->data, message->len);
    scr_str_release(message);
  } else {
    ScrStr *text = scr_dyn_string_coerce_js(self);
    if (text) {
      primitive = scr_dyn_new_str(text);
      scr_str_release(text);
    }
  }
  scr_dyn_release(self);
  ScrDyn *result = primitive ? scr_js_wrapper_apply(kind, method, primitive, args, argc) : NULL;
  scr_dyn_release(primitive);
  scr_dyn_release(name);
  return result;
}

/* Boolean.prototype.valueOf/toString as the prototype's own method values
 * (`Boolean.prototype.valueOf.call(true)`, an instance's read, a value
 * stored on an object and called on a foreign receiver): thisBooleanValue
 * of the call's receiver, then the method on that primitive. A receiver
 * that is not a boolean — including a String or Number wrapper — throws
 * Node's brand-check TypeError naming `name`. */
static ScrDyn *scr_js_wrapper_boolean_method_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrDyn *name = scr_box_get_ref(clo->caps[0]);
  ScrDyn *self = scr_dyn_this_get();
  ScrDyn *primitive = scr_js_wrapper_this_value(self, SCR_JS_WRAPPER_BOOLEAN, name->v.str->data);
  scr_dyn_release(self);
  ScrDyn *result =
      primitive ? scr_js_wrapper_apply(SCR_JS_WRAPPER_BOOLEAN, name->v.str->data, primitive, args, argc)
                : NULL;
  scr_dyn_release(primitive);
  scr_dyn_release(name);
  return result;
}

/* A new function value for Boolean's `name`. Its name string rides caps[0],
 * so the ScrDyn.fn name pointer stays valid as long as the function. */
static ScrDyn *scr_js_wrapper_boolean_method_create(const char *name) {
  ScrClosure *closure = scr_closure_new(NULL, 1);
  closure->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  ScrStr *text = scr_str_new(name, strlen(name));
  ScrDyn *held = scr_dyn_new_str(text);
  scr_str_release(text);
  scr_box_set_ref(closure->caps[0], held);
  return scr_dyn_new_func(closure, scr_js_wrapper_boolean_method_call, 0, "native:wrapper",
                          held->v.str->data);
}

/* The interned function value for Boolean's `name` (+1). valueOf and
 * toString are the two members; any other name (the frontend emits none)
 * gets its own function, which refuses through scr_js_wrapper_apply. */
static ScrDyn *scr_js_wrapper_boolean_method_value(const char *name) {
  int index = strcmp(name, "valueOf") == 0 ? 0 : strcmp(name, "toString") == 0 ? 1 : -1;
  if (index < 0) return scr_js_wrapper_boolean_method_create(name);
  scr_js_wrapper_register_cleanup();
  if (!scr_js_wrapper_boolean_methods[index])
    scr_js_wrapper_boolean_methods[index] =
        scr_js_wrapper_boolean_method_create(index == 0 ? "valueOf" : "toString");
  return scr_dyn_retain(scr_js_wrapper_boolean_methods[index]);
}

/* Defines `key` on `object` as a non-enumerable, writable, configurable
 * data property, the attributes of a builtin prototype member. */
/* Sets the attributes of the property `key` just added to `object`, when the
 * add succeeded. A frozen, sealed or non-extensible prototype refuses the
 * insert, and a refused insert leaves no property behind: there is no index
 * to set attributes on, and writing through the absent index (SIZE_MAX)
 * would run past the property table. Node's builtin prototypes carry their
 * `constructor` from the start, so a program only reaches this after it
 * froze the prototype itself, where Node's own define would throw. */
static void scr_js_wrapper_set_attrs(ScrDyn *object, const char *key, size_t len, bool writable,
                                     bool enumerable, bool configurable) {
  size_t index = scr_dyn_obj_index_of(object, key, len);
  if (index == SIZE_MAX) return;
  scr_dyn_obj_set_attrs_at(object, index, writable, enumerable, configurable);
}

static void scr_js_wrapper_define_hidden(ScrDyn *object, const char *key, ScrDyn *value) {
  size_t len = strlen(key);
  scr_dyn_obj_set(object, key, len, value);
  scr_js_wrapper_set_attrs(object, key, len, true, false, true);
}

static ScrDyn *scr_js_wrapper_method_value(const char *name, int kind, uint32_t length) {
  /* Boolean's two members are the interned values a method-value read
   * answers, so `Boolean.prototype.valueOf` and a wrapper's own read are
   * the same function object. */
  if (kind == SCR_JS_WRAPPER_BOOLEAN) return scr_js_wrapper_boolean_method_value(name);
  ScrClosure *closure = scr_closure_new(NULL, 2);
  closure->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  ScrStr *text = scr_str_new(name, strlen(name));
  scr_box_set_ref(closure->caps[0], scr_dyn_new_str(text));
  scr_str_release(text);
  closure->caps[1] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  scr_box_set_ref(closure->caps[1], scr_dyn_new_num((double)kind));
  return scr_dyn_new_func(closure, scr_js_wrapper_method, length, "native:wrapper", name);
}

/* The prototype members, with Node's `length` values. */
typedef struct { const char *name; uint32_t length; } ScrJsWrapperMember;

static const ScrJsWrapperMember scr_js_wrapper_string_members[] = {
  {"anchor", 1}, {"at", 1}, {"big", 0}, {"blink", 0}, {"bold", 0}, {"charAt", 1},
  {"charCodeAt", 1}, {"codePointAt", 1}, {"concat", 1}, {"endsWith", 1}, {"fixed", 0},
  {"fontcolor", 1}, {"fontsize", 1}, {"includes", 1}, {"indexOf", 1}, {"isWellFormed", 0},
  {"italics", 0}, {"lastIndexOf", 1}, {"link", 1}, {"localeCompare", 1}, {"match", 1},
  {"matchAll", 1}, {"normalize", 0}, {"padEnd", 1}, {"padStart", 1}, {"repeat", 1},
  {"replace", 2}, {"replaceAll", 2}, {"search", 1}, {"slice", 2}, {"small", 0},
  {"split", 2}, {"startsWith", 1}, {"strike", 0}, {"sub", 0}, {"substr", 2},
  {"substring", 2}, {"sup", 0}, {"toLocaleLowerCase", 0}, {"toLocaleUpperCase", 0},
  {"toLowerCase", 0}, {"toString", 0}, {"toUpperCase", 0}, {"toWellFormed", 0},
  {"trim", 0}, {"trimEnd", 0}, {"trimLeft", 0}, {"trimRight", 0}, {"trimStart", 0},
  {"valueOf", 0}, {NULL, 0},
};
static const ScrJsWrapperMember scr_js_wrapper_number_members[] = {
  {"toExponential", 1}, {"toFixed", 1}, {"toPrecision", 1}, {"toString", 1},
  {"valueOf", 0}, {"toLocaleString", 0}, {NULL, 0},
};
static const ScrJsWrapperMember scr_js_wrapper_boolean_members[] = {
  {"toString", 0}, {"valueOf", 0}, {NULL, 0},
};
static const ScrJsWrapperMember scr_js_wrapper_bigint_members[] = {
  {"toLocaleString", 0}, {"toString", 1}, {"valueOf", 0}, {NULL, 0},
};
static const ScrJsWrapperMember scr_js_wrapper_symbol_members[] = {
  {"toString", 0}, {"valueOf", 0}, {NULL, 0},
};

/* An object with the [[PrimitiveValue]] slot of kind `kind` over
 * `primitive` (borrowed; already the converted primitive) and, for a
 * String, its index properties and `length`. Its prototype is still
 * Object.prototype. +1. */
static ScrDyn *scr_js_wrapper_object(int kind, ScrDyn *primitive) {
  ScrJsWrapperSlot *slot = malloc(sizeof *slot);
  if (!slot) scr_trap("scriptc: out of memory\n");
  *slot = (ScrJsWrapperSlot){ 0, kind, scr_dyn_retain(primitive), NULL };
  /* scr_dyn_new_obj_with_identity retains once: the object's reference. */
  ScrDyn *object = scr_dyn_new_obj_with_identity(slot, scr_js_wrapper_slot_retain, scr_js_wrapper_slot_access);
  slot->object = object;
  if (kind == SCR_JS_WRAPPER_STRING) {
    /* Each UTF-16 code unit is an own index property. */
    ScrStr *text = primitive->v.str;
    double units = scr_str_utf16_len(text);
    for (double i = 0; i < units; i++) {
      ScrStr *code_unit = scr_str_char_at(text, i); /* +1 */
      ScrDyn *unit = scr_dyn_new_str(code_unit);
      scr_str_release(code_unit);
      char key[32];
      int key_len = snprintf(key, sizeof key, "%.0f", i);
      scr_dyn_obj_set(object, key, (size_t)key_len, unit);
      scr_js_wrapper_set_attrs(object, key, (size_t)key_len, false, true, false);
    }
    scr_dyn_obj_set(object, "length", 6, scr_dyn_new_num(units));
    scr_js_wrapper_set_attrs(object, "length", 6, false, false, false);
  }
  return object;
}

/* Symbol.prototype.description's getter (scr_js_wrapper_define_description):
 * the receiver's symbol description, or undefined when it has none. */
static ScrDyn *scr_js_wrapper_description_get(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  ScrDyn *self = scr_dyn_this_get();
  ScrDyn *primitive = scr_js_wrapper_this_value(self, SCR_JS_WRAPPER_SYMBOL, "description");
  scr_dyn_release(self);
  if (!primitive) return NULL;
  ScrStr *description = primitive->v.symbol.description
                            ? primitive->v.symbol.description(primitive->v.symbol.value)
                            : NULL;
  ScrDyn *result = description ? scr_dyn_new_str(description) : scr_dyn_retain(scr_dyn_undefined());
  scr_str_release(description);
  scr_dyn_release(primitive);
  return result;
}

/* Defines the Symbol.prototype.description getter: non-enumerable, no
 * setter, configurable, like Node's. */
static void scr_js_wrapper_define_description(ScrDyn *prototype) {
  ScrClosure *closure = scr_closure_new(NULL, 0);
  ScrDyn *getter =
      scr_dyn_new_func(closure, scr_js_wrapper_description_get, 0, "native:wrapper", "description");
  scr_dyn_obj_set_accessor(prototype, "description", 11, getter, NULL);
  scr_js_wrapper_set_attrs(prototype, "description", 11, true, false, true);
}

/* Symbol.prototype[Symbol.toPrimitive]: the receiver's symbol, so ToString
 * and ToNumber of a Symbol wrapper throw the symbol conversion TypeError as
 * in Node. */
static ScrDyn *scr_js_wrapper_symbol_to_primitive(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  ScrDyn *self = scr_dyn_this_get();
  ScrDyn *primitive = scr_js_wrapper_this_value(self, SCR_JS_WRAPPER_SYMBOL, "[ @@toPrimitive ]");
  scr_dyn_release(self);
  return primitive;
}

/* Defines Symbol.prototype's Symbol.toPrimitive member: non-enumerable,
 * non-writable, configurable, like Node's. The symbol exists once the
 * program has made it or this member asks for it. */
static void scr_js_wrapper_define_symbol_to_primitive(ScrDyn *prototype) {
  const ScrDyn *key = scr_dyn_to_primitive_symbol();
  if (!key && scr_sym_well_known_make_hook) {
    scr_sym_well_known_make_hook("toPrimitive", 11);
    key = scr_dyn_to_primitive_symbol();
  }
  if (!key) return;
  ScrDyn *descriptor = scr_dyn_new_obj();
  ScrClosure *closure = scr_closure_new(NULL, 0);
  scr_dyn_obj_set(descriptor, "value", 5,
                  scr_dyn_new_func(closure, scr_js_wrapper_symbol_to_primitive, 1,
                                   "native:wrapper", "[Symbol.toPrimitive]"));
  scr_dyn_obj_set(descriptor, "writable", 8, scr_dyn_new_bool(false));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(false));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  ScrDyn *defined = scr_dyn_define_property(prototype, (ScrDyn *)key, descriptor);
  scr_dyn_release(defined);
  scr_dyn_release(descriptor);
}

/* Symbol.toStringTag of a builtin prototype: `tag` as a non-writable,
 * non-enumerable, configurable property, as Node defines it. The symbol
 * exists once the program has made it or this property asks for it. */
static void scr_js_wrapper_define_tag(ScrDyn *prototype, const char *tag) {
  const ScrDyn *key = scr_dyn_to_string_tag_symbol();
  if (!key && scr_sym_well_known_make_hook) {
    scr_sym_well_known_make_hook("toStringTag", 11);
    key = scr_dyn_to_string_tag_symbol();
  }
  if (!key) return;
  ScrDyn *descriptor = scr_dyn_new_obj();
  ScrStr *text = scr_str_new(tag, strlen(tag));
  scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_new_str(text));
  scr_str_release(text);
  scr_dyn_obj_set(descriptor, "writable", 8, scr_dyn_new_bool(false));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(false));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  ScrDyn *defined = scr_dyn_define_property(prototype, (ScrDyn *)key, descriptor);
  scr_dyn_release(defined);
  scr_dyn_release(descriptor);
}

/* Records the program's compiled constructor for one kind; the first install
 * for a kind stands. A prototype this thread built before the install takes
 * the value now, and one a program changed keeps what it set. */
void scr_js_wrapper_install_constructors(double kind_number, ScrDyn *constructor) {
  int kind = (int)kind_number;
  if (!constructor || kind < 0 || kind >= SCR_JS_WRAPPER_KINDS) return;
  if (scr_js_wrapper_constructors[kind]) return;
  scr_js_wrapper_register_cleanup();
  scr_js_wrapper_constructors[kind] = scr_dyn_retain(constructor);
  ScrDyn *prototype = scr_js_wrapper_prototypes[kind];
  if (prototype && scr_dyn_obj_index_of(prototype, "constructor", 11) == SIZE_MAX &&
      scr_dyn_is_extensible(prototype)) {
    scr_js_wrapper_define_hidden(prototype, "constructor", scr_dyn_retain(constructor));
    scr_dyn_fn_seed_prototype(constructor, scr_dyn_retain(prototype));
  }
}

/* The kind's prototype object (borrowed), built on first use with
 * `constructor` (the compiled constructor value) and the members above.
 * As in Node, a String, Number or Boolean prototype is itself a wrapper of
 * "", 0 or false, so its valueOf and toString answer that primitive; the
 * BigInt and Symbol prototypes hold no primitive, so every member of theirs
 * rejects the prototype as a receiver. Its own prototype is
 * Object.prototype. */
static ScrDyn *scr_js_wrapper_prototype(int kind, ScrDyn *constructor) {
  if (scr_js_wrapper_prototypes[kind]) return scr_js_wrapper_prototypes[kind];
  scr_js_wrapper_register_cleanup();
<<<<<<< HEAD
  ScrDyn *primitive;
  if (kind == SCR_JS_WRAPPER_STRING) {
    ScrStr *empty = scr_str_new("", 0);
    primitive = scr_dyn_new_str(empty);
    scr_str_release(empty);
  } else if (kind == SCR_JS_WRAPPER_BIGINT) {
    ScrBigInt *zero = scr_bigint_from_i64(0);
    primitive = scr_dyn_new_bigint(zero);
    scr_bigint_release(zero);
  } else if (kind == SCR_JS_WRAPPER_SYMBOL) {
    ScrSym *symbol = scr_sym_new(NULL);
    primitive = scr_dyn_new_symbol(symbol);
    scr_sym_release(symbol);
=======
  ScrDyn *prototype;
  if (kind == SCR_JS_WRAPPER_BIGINT || kind == SCR_JS_WRAPPER_SYMBOL) {
    prototype = scr_dyn_new_obj();
>>>>>>> pr-5317
  } else {
    ScrDyn *primitive;
    if (kind == SCR_JS_WRAPPER_STRING) {
      ScrStr *empty = scr_str_new("", 0);
      primitive = scr_dyn_new_str(empty);
      scr_str_release(empty);
    } else {
      primitive = kind == SCR_JS_WRAPPER_NUMBER ? scr_dyn_new_num(0) : scr_dyn_new_bool(false);
    }
    prototype = scr_js_wrapper_object(kind, primitive);
    scr_dyn_release(primitive);
  }
  ScrDyn *own_constructor = constructor ? constructor : scr_js_wrapper_constructors[kind];
  if (own_constructor) {
    scr_js_wrapper_define_hidden(prototype, "constructor", scr_dyn_retain(own_constructor));
    scr_dyn_fn_seed_prototype(own_constructor, scr_dyn_retain(prototype));
  }
<<<<<<< HEAD
  const ScrJsWrapperMember *members = kind == SCR_JS_WRAPPER_STRING   ? scr_js_wrapper_string_members
                                      : kind == SCR_JS_WRAPPER_NUMBER ? scr_js_wrapper_number_members
                                      : kind == SCR_JS_WRAPPER_BOOLEAN
                                          ? scr_js_wrapper_boolean_members
                                      : kind == SCR_JS_WRAPPER_BIGINT ? scr_js_wrapper_bigint_members
                                                                      : scr_js_wrapper_symbol_members;
=======
  const ScrJsWrapperMember *members = kind == SCR_JS_WRAPPER_STRING ? scr_js_wrapper_string_members
                                    : kind == SCR_JS_WRAPPER_NUMBER ? scr_js_wrapper_number_members
                                    : kind == SCR_JS_WRAPPER_BOOLEAN ? scr_js_wrapper_boolean_members
                                    : kind == SCR_JS_WRAPPER_BIGINT ? scr_js_wrapper_bigint_members
                                    : scr_js_wrapper_symbol_members;
>>>>>>> pr-5317
  for (const ScrJsWrapperMember *m = members; m->name; m++)
    scr_js_wrapper_define_hidden(prototype, m->name, scr_js_wrapper_method_value(m->name, kind, m->length));
  if (kind == SCR_JS_WRAPPER_SYMBOL) scr_js_wrapper_define_description(prototype);
  if (kind == SCR_JS_WRAPPER_SYMBOL) scr_js_wrapper_define_symbol_to_primitive(prototype);
  if (kind == SCR_JS_WRAPPER_BIGINT || kind == SCR_JS_WRAPPER_SYMBOL)
    scr_js_wrapper_define_tag(prototype, scr_js_wrapper_names[kind]);
  scr_js_wrapper_prototypes[kind] = prototype;
  return prototype;
}

/* `Number.prototype` / `Boolean.prototype` read as a JavaScript value
 * (dyn.builtinPrototype): the wrapper unit's prototype object, so the
 * program that reads the value and the program's wrappers share ONE object
 * per kind. `kind` spells the constructor the frontend marked ("String",
 * "Number" or "Boolean"); `constructor` is that compiled constructor value
 * (borrowed), which receives the prototype. +1. */
ScrDyn *scr_dyn_builtin_prototype(const ScrStr *kind, ScrDyn *constructor) {
  for (int k = 0; k < SCR_JS_WRAPPER_KINDS; k++) {
    size_t len = strlen(scr_js_wrapper_names[k]);
    if (kind->len == len && memcmp(kind->data, scr_js_wrapper_names[k], len) == 0)
      return scr_dyn_retain(scr_js_wrapper_prototype(k, constructor));
  }
  scr_trap("scriptc: unknown builtin prototype kind\n");
  return NULL;
}

/* Boolean.prototype as a value in a JavaScript source (+1): the wrapper
 * unit's own prototype object, the one `new Boolean(v)` instances inherit
 * from, so a method read from it is the interned member above and accepts
 * a primitive boolean or a Boolean wrapper receiver. */
ScrDyn *scr_js_wrapper_boolean_prototype(ScrDyn *constructor) {
  return scr_dyn_retain(scr_js_wrapper_prototype(SCR_JS_WRAPPER_BOOLEAN, constructor));
}

/* The wrapper of kind `kind` over `primitive` (borrowed; already the
 * converted primitive). +1. */
static ScrDyn *scr_js_wrapper_make(int kind, ScrDyn *primitive,
                                  ScrDyn *const constructors[SCR_JS_WRAPPER_KINDS]) {
  ScrDyn *object = scr_js_wrapper_object(kind, primitive);
  object->prototype =
      scr_dyn_retain(scr_js_wrapper_prototype(kind, kind < 3 ? constructors[kind] : NULL));
  return object;
}

/* structuredClone's copy of a wrapper: the same kind over the same
 * primitive, sharing this thread's prototype of that kind (which exists
 * because the original does). NULL for a value that is not a wrapper, and
 * for a Symbol wrapper, which cannot be cloned. */
static ScrDyn *scr_js_wrapper_clone_value(const ScrDyn *value) {
  ScrJsWrapperSlot *slot = scr_js_wrapper_slot_of(value);
  if (!slot) return NULL;
  if (slot->kind == SCR_JS_WRAPPER_SYMBOL) {
    scr_js_wrapper_slot_drop(slot);
    scr_js_wrapper_symbol_clone_error();
    return NULL;
  }
  ScrDyn *copy = scr_js_wrapper_make(slot->kind, slot->primitive, scr_js_wrapper_no_constructors);
  scr_js_wrapper_slot_drop(slot);
  return copy;
}

static bool scr_js_wrapper_is_value(const ScrDyn *value) {
  ScrJsWrapperSlot *slot = scr_js_wrapper_slot_of(value);
  scr_js_wrapper_slot_drop(slot);
  return slot != NULL;
}

/* The wrapper as a message node's payload: its [[PrimitiveValue]] (+1), or
 * true with NULL for a Symbol wrapper, which cannot be cloned. */
static bool scr_js_wrapper_message_primitive(const ScrDyn *value, ScrDyn **primitive) {
  ScrJsWrapperSlot *slot = scr_js_wrapper_slot_of(value);
  if (!slot) return false;
  if (slot->kind == SCR_JS_WRAPPER_SYMBOL) {
    scr_js_wrapper_slot_drop(slot);
    scr_js_wrapper_symbol_clone_error();
    return true;
  }
  *primitive = scr_dyn_retain(slot->primitive);
  scr_js_wrapper_slot_drop(slot);
  return true;
}

/* The wrapper a decoded message's primitive stands for, in this thread. */
static ScrDyn *scr_js_wrapper_box(const ScrDyn *primitive) {
  scr_js_wrapper_install_consumers();
  ScrDyn *value = (ScrDyn *)primitive;
  switch (primitive->kind) {
  case SCR_DYN_STR:
    return scr_js_wrapper_make(SCR_JS_WRAPPER_STRING, value, scr_js_wrapper_no_constructors);
  case SCR_DYN_NUM:
    return scr_js_wrapper_make(SCR_JS_WRAPPER_NUMBER, value, scr_js_wrapper_no_constructors);
  case SCR_DYN_BOOL:
    return scr_js_wrapper_make(SCR_JS_WRAPPER_BOOLEAN, value, scr_js_wrapper_no_constructors);
  case SCR_DYN_BIGINT:
    return scr_js_wrapper_make(SCR_JS_WRAPPER_BIGINT, value, scr_js_wrapper_no_constructors);
  default:
    return scr_js_wrapper_make(SCR_JS_WRAPPER_SYMBOL, value, scr_js_wrapper_no_constructors);
  }
}

static const ScrMessageWrapperOps scr_js_wrapper_message_ops = {
  scr_js_wrapper_message_primitive, scr_js_wrapper_box };

/* A wrapper's consumers that can copy instead of refusing (structuredClone)
 * and the message format's carry: installed when the unit links, so a
 * thread that only receives a wrapper still decodes it. */
/* Object.getPrototypeOf of a primitive kind
 * (0 String, 1 Number, 2 Boolean, 3 BigInt, 4 Symbol): the wrapper unit's
 * prototype object, the one X.prototype reads, so the edge and the value
 * share identity. +1. */
static ScrDyn *scr_js_wrapper_primitive_proto(double kind) {
  if (kind < 0 || kind >= SCR_JS_WRAPPER_KINDS) return NULL;
  return scr_dyn_retain(scr_js_wrapper_prototype((int)kind, NULL));
}

/* Installed when the unit links, not on the first wrapper: a program may
 * ask Object.getPrototypeOf("x") before it creates any wrapper, and a
 * thread that only receives a wrapper must still decode it. */
__attribute__((constructor)) static void scr_js_wrapper_install_hooks(void) {
  scr_js_wrapper_primitive_proto_hook = scr_js_wrapper_primitive_proto;
  scr_message_set_wrapper_ops(&scr_js_wrapper_message_ops);
}

static void scr_js_wrapper_install_consumers(void) {
  static SCR_TL bool installed;
  if (installed) return;
  installed = true;
  scr_js_wrapper_clone_hook = scr_js_wrapper_clone_value;
}

/* `new String(v)` / `new Number(v)` / `new Boolean(v)`: kind 0, 1 or 2;
 * `value` is the argument (the undefined value is converted like any
 * other: callers pass "", 0 or false for an omitted argument), and
 * `constructor` the compiled constructor of that kind. +1, or NULL with the
 * conversion's exception pending. All arguments borrowed. */
ScrDyn *scr_js_wrapper_new(double kind_number, ScrDyn *value, ScrDyn *constructor) {
  int kind = (int)kind_number;
  scr_js_wrapper_install_consumers();
  ScrDyn *constructors[SCR_JS_WRAPPER_KINDS] = { NULL, NULL, NULL, NULL, NULL };
  constructors[kind] = constructor;
  if (kind == SCR_JS_WRAPPER_BIGINT || kind == SCR_JS_WRAPPER_SYMBOL) {
    ScrJsonBuf text;
    scr_jb_init(&text);
    scr_jb_puts(&text, scr_js_wrapper_names[kind]);
    scr_jb_puts(&text, " is not a constructor");
    ScrStr *message = scr_jb_finish(&text);
    scr_throw_error_msg(SCR_ERR_TYPE, message->data, message->len);
    scr_str_release(message);
    return NULL;
  }
  ScrDyn *primitive = NULL;
  if (kind == SCR_JS_WRAPPER_STRING) {
    if (value->kind == SCR_DYN_SYMBOL) {
      static const char message[] = "Cannot convert a Symbol value to a string";
      scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
      return NULL;
    }
    ScrStr *text = scr_dyn_string_coerce_js(value);
    if (!text) return NULL;
    primitive = scr_dyn_new_str(text);
    scr_str_release(text);
  } else if (kind == SCR_JS_WRAPPER_NUMBER) {
    double number = scr_dyn_number_constructor(value);
    if (scr_exc_pending()) return NULL;
    primitive = scr_dyn_new_num(number);
  } else {
    primitive = scr_dyn_new_bool(scr_dyn_truthy(value));
  }
  ScrDyn *object = scr_js_wrapper_make(kind, primitive, constructors);
  scr_dyn_release(primitive);
  return object;
}

/* ToObject: a wrapper for a string, number, boolean, bigint or symbol; the
 * value itself for an object; a fresh ordinary object for null and
 * undefined (the Object constructor's answer, not ToObject's TypeError).
 * +1. */
ScrDyn *scr_js_wrapper_to_object(ScrDyn *value, ScrDyn *string_ctor, ScrDyn *number_ctor,
                                 ScrDyn *boolean_ctor, ScrDyn *bigint_ctor, ScrDyn *symbol_ctor) {
  scr_js_wrapper_install_consumers();
  ScrDyn *const constructors[SCR_JS_WRAPPER_KINDS] = { string_ctor, number_ctor, boolean_ctor,
                                                       bigint_ctor, symbol_ctor };
  switch (value->kind) {
  case SCR_DYN_STR: return scr_js_wrapper_make(SCR_JS_WRAPPER_STRING, value, constructors);
  case SCR_DYN_NUM: return scr_js_wrapper_make(SCR_JS_WRAPPER_NUMBER, value, constructors);
  case SCR_DYN_BOOL: return scr_js_wrapper_make(SCR_JS_WRAPPER_BOOLEAN, value, constructors);
  case SCR_DYN_BIGINT: return scr_js_wrapper_make(SCR_JS_WRAPPER_BIGINT, value, constructors);
  case SCR_DYN_SYMBOL: return scr_js_wrapper_make(SCR_JS_WRAPPER_SYMBOL, value, constructors);
  case SCR_DYN_UNDEF:
  case SCR_DYN_NULL: return scr_dyn_new_obj();
<<<<<<< HEAD
  case SCR_DYN_BIGINT: return scr_js_wrapper_make(SCR_JS_WRAPPER_BIGINT, value, constructors);
  case SCR_DYN_SYMBOL: return scr_js_wrapper_make(SCR_JS_WRAPPER_SYMBOL, value, constructors);
=======
>>>>>>> pr-5317
  default: return scr_dyn_retain(value);
  }
}

/* `value instanceof String/Number/Boolean/BigInt/Symbol`: the kind's
 * prototype on the value's prototype chain. A primitive is never an
 * instance; a prototype that was never built is on no chain. */
bool scr_js_wrapper_instance_of(ScrDyn *value, double kind_number) {
  ScrDyn *prototype = scr_js_wrapper_prototypes[(int)kind_number];
  if (!prototype || value->kind != SCR_DYN_OBJ) return false;
  for (const ScrDyn *current = value->prototype; current; current = current->prototype)
    if (current == prototype) return true;
  return false;
}

/* Object.prototype.toString: a String, Number or Boolean wrapper without a
 * string Symbol.toStringTag answers its kind's tag; a BigInt or Symbol
 * wrapper answers its kind when the program has no Symbol unit, which is the
 * only way a tag could shadow it, and the tag its prototype inherits
 * otherwise. +1. */
ScrStr *scr_js_wrapper_object_tag(ScrDyn *value) {
  ScrJsWrapperSlot *slot = scr_js_wrapper_slot_of(value);
  if (!slot) return scr_dyn_object_tag_of(value);
  int kind = slot->kind;
  scr_js_wrapper_slot_drop(slot);
<<<<<<< HEAD
  ScrStr *ordinary = scr_dyn_object_tag_of(value);
  if (!ordinary) return NULL;
  /* An explicit @@toStringTag wins over the builtin tag. */
  if (ordinary->len != 15 || memcmp(ordinary->data, "[object Object]", 15) != 0) return ordinary;
  scr_str_release(ordinary);
  const char *tag = kind == SCR_JS_WRAPPER_STRING ? "[object String]"
                    : kind == SCR_JS_WRAPPER_NUMBER ? "[object Number]"
                    : kind == SCR_JS_WRAPPER_BOOLEAN ? "[object Boolean]"
                    : kind == SCR_JS_WRAPPER_BIGINT ? "[object BigInt]"
                                                    : "[object Symbol]";
  return scr_str_new(tag, strlen(tag));
=======
  const ScrDyn *key = scr_dyn_to_string_tag_symbol();
  if (!key) {
    static const char *const unshadowed[SCR_JS_WRAPPER_KINDS] = {
      "[object String]", "[object Number]", "[object Boolean]", "[object BigInt]", "[object Symbol]" };
    if (kind == SCR_JS_WRAPPER_BIGINT || kind == SCR_JS_WRAPPER_SYMBOL) {
      const ScrDyn *default_prototype = scr_js_wrapper_prototypes[kind];
      const ScrDyn *proto = value->prototype;
      while (proto && proto != default_prototype) proto = proto->prototype;
      if (!proto) return scr_str_new("[object Object]", 15);
    }
    return scr_str_new(unshadowed[kind], strlen(unshadowed[kind]));
  }
  ScrDyn *held = scr_dyn_retain(value);
  ScrDyn *tag = scr_dyn_symbol_key_get(value, key, true);
  scr_dyn_release(held);
  if (tag || scr_exc_pending()) {
    ScrStr *custom = NULL;
    if (tag && tag->kind == SCR_DYN_STR) {
      ScrJsonBuf text;
      scr_jb_init(&text);
      scr_jb_puts(&text, "[object ");
      scr_jb_write(&text, tag->v.str->data, tag->v.str->len);
      scr_jb_putc(&text, ']');
      custom = scr_jb_finish(&text);
    }
    scr_dyn_release(tag);
    if (custom || scr_exc_pending()) return custom;
  }
  static const char *const tags[SCR_JS_WRAPPER_KINDS] = {
    "[object String]", "[object Number]", "[object Boolean]", "[object Object]", "[object Object]" };
  return scr_str_new(tags[kind], strlen(tags[kind]));
>>>>>>> pr-5317
}

/* util.types.isStringObject/isNumberObject/isBooleanObject/isBigIntObject/
 * isSymbolObject/isBoxedPrimitive. */
bool scr_js_wrapper_type_is(ScrDyn *value, ScrStr *probe) {
  ScrJsWrapperSlot *slot = scr_js_wrapper_slot_of(value);
  if (!slot) return false;
  int kind = slot->kind;
  scr_js_wrapper_slot_drop(slot);
#define PROBE(name) (probe->len == sizeof(name) - 1 && memcmp(probe->data, name, sizeof(name) - 1) == 0)
  if (PROBE("isBoxedPrimitive")) return true;
  if (PROBE("isStringObject")) return kind == SCR_JS_WRAPPER_STRING;
  if (PROBE("isNumberObject")) return kind == SCR_JS_WRAPPER_NUMBER;
  if (PROBE("isBooleanObject")) return kind == SCR_JS_WRAPPER_BOOLEAN;
  if (PROBE("isBigIntObject")) return kind == SCR_JS_WRAPPER_BIGINT;
  if (PROBE("isSymbolObject")) return kind == SCR_JS_WRAPPER_SYMBOL;
#undef PROBE
  return false;
}

/* The objects and arrays of a guarded value's graph still to search (a
 * stack), and the ones already reached (an open-addressing set of
 * addresses), each in inline storage until it outgrows it. */
typedef struct {
  const ScrDyn **stack;
  size_t depth, stack_cap;
  const ScrDyn **seen;
  size_t seen_count, seen_cap; /* seen_cap is a power of two */
  const ScrDyn *stack_inline[32];
  const ScrDyn *seen_inline[64];
} ScrJsWrapperWalk;

static size_t scr_js_wrapper_seen_slot(const ScrDyn *const *seen, size_t cap, const ScrDyn *value) {
  size_t i = ((uintptr_t)value >> 4) * 0x9E3779B97F4A7C15ull & (cap - 1);
  while (seen[i] && seen[i] != value) i = (i + 1) & (cap - 1);
  return i;
}

/* Adds an object or array to the search unless it was already reached. */
static void scr_js_wrapper_walk_reach(ScrJsWrapperWalk *walk, const ScrDyn *value) {
  if (!value || (value->kind != SCR_DYN_OBJ && value->kind != SCR_DYN_ARR)) return;
  size_t i = scr_js_wrapper_seen_slot(walk->seen, walk->seen_cap, value);
  if (walk->seen[i]) return;
  walk->seen[i] = value;
  if (++walk->seen_count * 2 > walk->seen_cap) {
    size_t cap = walk->seen_cap * 2;
    const ScrDyn **grown = calloc(cap, sizeof *grown);
    if (!grown) scr_trap("scriptc: out of memory\n");
    for (size_t j = 0; j < walk->seen_cap; j++)
      if (walk->seen[j]) grown[scr_js_wrapper_seen_slot(grown, cap, walk->seen[j])] = walk->seen[j];
    if (walk->seen != walk->seen_inline) free(walk->seen);
    walk->seen = grown;
    walk->seen_cap = cap;
  }
  if (walk->depth == walk->stack_cap) {
    size_t cap = walk->stack_cap * 2;
    const ScrDyn **grown = malloc(cap * sizeof *grown);
    if (!grown) scr_trap("scriptc: out of memory\n");
    memcpy(grown, walk->stack, walk->depth * sizeof *grown);
    if (walk->stack != walk->stack_inline) free(walk->stack);
    walk->stack = grown;
    walk->stack_cap = cap;
  }
  walk->stack[walk->depth++] = value;
}

/* Whether `value`'s own data graph (array elements, own data properties of
 * ordinary objects and arrays; accessors are not called) holds a wrapper.
 * Each object and array is searched once, so shared and cyclic references
 * end the search. */
static bool scr_js_wrapper_found(const ScrDyn *value) {
  if (value->kind != SCR_DYN_OBJ && value->kind != SCR_DYN_ARR) return false;
  ScrJsWrapperWalk walk;
  walk.stack = walk.stack_inline;
  walk.depth = 0;
  walk.stack_cap = sizeof walk.stack_inline / sizeof *walk.stack_inline;
  walk.seen = walk.seen_inline;
  walk.seen_count = 0;
  walk.seen_cap = sizeof walk.seen_inline / sizeof *walk.seen_inline;
  memset(walk.seen_inline, 0, sizeof walk.seen_inline);
  scr_js_wrapper_walk_reach(&walk, value);
  bool found = false;
  while (!found && walk.depth > 0) {
    const ScrDyn *current = walk.stack[--walk.depth];
    if (current->kind == SCR_DYN_OBJ) {
      ScrJsWrapperSlot *slot = scr_js_wrapper_slot_of(current);
      if (slot) {
        scr_js_wrapper_slot_drop(slot);
        found = true;
        break;
      }
      for (size_t i = 0; i < scr_dyn_obj_count(current); i++) {
        ScrDynProp prop = scr_dyn_obj_prop_at(current, i);
        if (!prop.accessor) scr_js_wrapper_walk_reach(&walk, prop.value);
      }
    } else {
      for (size_t i = 0; i < current->v.arr.len; i++) scr_js_wrapper_walk_reach(&walk, current->v.arr.items[i]);
    }
  }
  if (walk.stack != walk.stack_inline) free(walk.stack);
  if (walk.seen != walk.seen_inline) free(walk.seen);
  return found;
}

static void scr_js_wrapper_refuse(const ScrStr *consumer) {
  ScrJsonBuf text;
  scr_jb_init(&text);
  scr_jb_put_str(&text, consumer);
  scr_jb_puts(&text, " of a primitive wrapper object (new String/Number/Boolean or Object(primitive)) is not supported yet");
  ScrStr *message = scr_jb_finish(&text);
  scr_throw_error_msg_code(SCR_ERR_ERROR, message->data, message->len, "SC2020");
  scr_str_release(message);
}

/* The value (+1), or the not-supported Error and NULL when its own data
 * graph holds a wrapper: the consumer named by `consumer` cannot read the
 * [[PrimitiveValue]] slot yet. */
ScrDyn *scr_js_wrapper_guard(ScrDyn *value, ScrStr *consumer) {
  if (scr_js_wrapper_found(value)) {
    scr_js_wrapper_refuse(consumer);
    return NULL;
  }
  return scr_dyn_retain(value);
}

/* scr_js_wrapper_guard over each element of a list of dynamic values. */
ScrArr *scr_js_wrapper_guard_list(ScrArr *values, ScrStr *consumer) {
  for (size_t i = 0; i < values->len; i++) {
    ScrDyn *value = scr_arr_get_ref(values, (double)i); /* +1 */
    bool found = scr_js_wrapper_found(value);
    scr_dyn_release(value);
    if (found) {
      scr_js_wrapper_refuse(consumer);
      return NULL;
    }
  }
  return scr_arr_retain(values);
}

/* Whether `member`, the value a call read as the callee's member `name`,
 * is this unit's String.prototype method of that name: the compiler then
 * runs its own lowering of the method on ToString of the receiver
 * (scr_js_wrapper_this_string), which is what the builtin does. */
bool scr_js_wrapper_is_string_method(ScrDyn *member, ScrStr *name) {
  if (member->kind != SCR_DYN_FUNC || member->v.fn.thunk != scr_js_wrapper_method) return false;
  ScrDyn *member_name = scr_box_get_ref(member->v.fn.clo->caps[0]);
  ScrDyn *kind = scr_box_get_ref(member->v.fn.clo->caps[1]);
  bool builtin = (int)kind->v.num == SCR_JS_WRAPPER_STRING && member_name->v.str->len == name->len &&
                 memcmp(member_name->v.str->data, name->data, name->len) == 0;
  scr_dyn_release(kind);
  scr_dyn_release(member_name);
  return builtin;
}

/* The receiver of a String.prototype method: ToString of a value that is
 * neither undefined nor null (the method then sees the primitive). +1, or
 * NULL with the TypeError or the conversion's exception pending. */
ScrDyn *scr_js_wrapper_this_string(ScrDyn *value, ScrStr *name) {
  if (value->kind == SCR_DYN_UNDEF || value->kind == SCR_DYN_NULL) {
    ScrJsonBuf text;
    scr_jb_init(&text);
    scr_jb_puts(&text, "String.prototype.");
    scr_jb_put_str(&text, name);
    scr_jb_puts(&text, " called on null or undefined");
    ScrStr *message = scr_jb_finish(&text);
    scr_throw_error_msg(SCR_ERR_TYPE, message->data, message->len);
    scr_str_release(message);
    return NULL;
  }
  ScrStr *text = scr_dyn_string_coerce_js(value);
  if (!text) return NULL;
  ScrDyn *out = scr_dyn_new_str(text);
  scr_str_release(text);
  return out;
}
