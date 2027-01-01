/* White-box Unix-socket listen path: what a mode-setting listen creates, what
 * a failed mode change reports, and what happens to a destination name that is
 * already taken.
 *
 * A listen that sets readableAll/writableAll binds its socket in a private
 * staging directory beside the destination and publishes it with a rename that
 * replaces nothing, so the destination's own name is never resolved for the
 * mode change. A failed chmod removes the staged socket and the staging
 * directory, reports the chmod's errno as Node's 'uv_pipe_chmod' throw (Node
 * closes the handle and throws there instead of deferring a bind-style
 * 'listen' error), and queues no 'error'; a destination name that is already
 * taken, a symlink included, is left exactly as it was and the listen defers
 * its 'listen' error. The mode cases check the mode the file ends up with, at
 * an ordinary path, under a umask that strips the staging directory's owner
 * write bit, at one that fills sun_path exactly, at a destination whose
 * directory leaves no room for a staged name beside it, at a name with no
 * directory part, and against a symlink standing where the socket would go,
 * which must never reach the symlink's target.
 * fchmodat is a stub so the first case can fail the mode change where the
 * kernel would not; it delegates to the real call otherwise, which the mode
 * cases check. mkdirat is a stub so the staging cases can fail the directory's
 * creation, or create one the attempt must refuse, or leave an entry where the
 * staged socket goes, and can record that the name it is given is a bare name
 * under the descriptor, never a path.
 * Cleanup has two rules of its own: a bind that failed created nothing, so an
 * entry standing at the staged socket name is left alone, and a staging name is
 * removed only from a destination directory whose entries this user alone can
 * change — a directory another user may write without the sticky bit keeps the
 * name, while a sticky one, the mode /tmp uses, gives it up. */
#undef NDEBUG
#include <assert.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#if defined(__linux__)
#include <sys/syscall.h>
#endif
#include <sys/un.h>
#include <unistd.h>

#include "scr_dyn.h"
#include "scr_error.h"
#include "scr_exception.h"
#include "scr_net.h"
#include "scr_string.h"

/* The mode change as the cases below decide it: records the mode it was asked
 * for and fails with the errno they arm, so the post-bind failure path runs
 * without a filesystem that would refuse the call; every other case reaches
 * the real fchmodat through the pointer the stub starts with. */
static int (*scr_net_test_fchmodat_real)(int, const char *, mode_t, int) = fchmodat;
static int scr_net_test_mode_calls;
static mode_t scr_net_test_mode_value;
static int scr_net_test_mode_flags;
static int scr_net_test_mode_errno;
static int scr_net_test_fchmodat(int dirfd, const char *path, mode_t mode, int flags) {
  scr_net_test_mode_calls++;
  scr_net_test_mode_value = mode;
  scr_net_test_mode_flags = flags;
  if (scr_net_test_mode_errno != 0) {
    errno = scr_net_test_mode_errno;
    return -1;
  }
  return scr_net_test_fchmodat_real(dirfd, path, mode, flags);
}
#define fchmodat scr_net_test_fchmodat

/* The listen path's atomic mode change (fchmodat2) reaches fchmodat through
 * syscall(2); the wrapper routes that number to the stub above and every other
 * syscall the path may issue to the real one, so the armed failure runs the
 * same way whichever spelling applies the mode. */
#ifndef __NR_fchmodat2
#define __NR_fchmodat2 452
#endif
static long (*scr_net_test_syscall_real)(long, ...) = syscall;
static long scr_net_test_syscall(long number, ...) {
  va_list ap;
  va_start(ap, number);
  if (number == __NR_fchmodat2) {
    int dirfd = va_arg(ap, int);
    const char *name = va_arg(ap, const char *);
    mode_t mode = (mode_t)va_arg(ap, unsigned int);
    int flags = va_arg(ap, int);
    va_end(ap);
    return scr_net_test_fchmodat(dirfd, name, mode, flags);
  }
#ifdef SYS_renameat2
  if (number == SYS_renameat2) {
    int from_fd = va_arg(ap, int);
    const char *from = va_arg(ap, const char *);
    int to_fd = va_arg(ap, int);
    const char *to = va_arg(ap, const char *);
    unsigned int flags = va_arg(ap, unsigned int);
    va_end(ap);
    return scr_net_test_syscall_real(number, from_fd, from, to_fd, to, flags);
  }
#endif
  va_end(ap);
  errno = ENOSYS;
  return -1;
}
#define syscall scr_net_test_syscall

/* The staging directory's creation as the cases below decide it: records the
 * bare name it was given, fails with the errno they arm, or creates the
 * directory with the mode they force; every other case reaches the real
 * mkdirat with the mode the listen asks for. A case can also have the created
 * directory hold an entry named for the staged socket that this attempt did
 * not make, which a bind(2) then finds taken: the marker a failed bind must
 * leave alone. */
static int (*scr_net_test_mkdirat_real)(int, const char *, mode_t) = mkdirat;
static int scr_net_test_mkdirat_calls;
static int scr_net_test_mkdirat_errno;
static int scr_net_test_mkdirat_eexist; /* EEXIST answers before the real call */
static mode_t scr_net_test_mkdirat_force_mode;
static bool scr_net_test_mkdirat_plant_sock;
static char scr_net_test_mkdirat_name[32];
#define SCR_NET_TEST_MARKER "planted"
static int scr_net_test_mkdirat(int dirfd, const char *name, mode_t mode) {
  scr_net_test_mkdirat_calls++;
  snprintf(scr_net_test_mkdirat_name, sizeof scr_net_test_mkdirat_name, "%s", name);
  if (scr_net_test_mkdirat_eexist > 0) {
    scr_net_test_mkdirat_eexist--;
    errno = EEXIST;
    return -1;
  }
  if (scr_net_test_mkdirat_errno != 0) {
    errno = scr_net_test_mkdirat_errno;
    return -1;
  }
  int rc = scr_net_test_mkdirat_real(dirfd, name, mode);
  if (rc == 0 && scr_net_test_mkdirat_force_mode != 0)
    (void)scr_net_test_fchmodat_real(dirfd, name, scr_net_test_mkdirat_force_mode, 0);
  if (rc == 0 && scr_net_test_mkdirat_plant_sock) {
    int staged = openat(dirfd, name, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    assert(staged >= 0);
    int marker = openat(staged, "s", O_CREAT | O_WRONLY | O_TRUNC | O_CLOEXEC, 0600);
    assert(marker >= 0);
    assert(write(marker, SCR_NET_TEST_MARKER, strlen(SCR_NET_TEST_MARKER)) ==
           (ssize_t)strlen(SCR_NET_TEST_MARKER));
    close(marker);
    close(staged);
  }
  return rc;
}
#define mkdirat scr_net_test_mkdirat
#include "scr_net.c"

static ScrError *scr_net_test_error(void) {
  ScrExcCell *cell = scr_exc_current_cell();
  assert(cell->kind == SCR_EXC_OBJ);
  return cell->payload;
}

static mode_t scr_net_test_file_mode(const char *path) {
  struct stat st;
  assert(stat(path, &st) == 0);
  return st.st_mode & 0777;
}

/* The entries in `path`, "." and ".." aside: a mode-setting listen stages its
 * socket in a private directory beside the destination, and every case that
 * reaches that staging leaves the directory behind empty. */
static size_t scr_net_test_dir_entries(const char *path) {
  DIR *dir = opendir(path);
  assert(dir != NULL);
  size_t entries = 0;
  struct dirent *entry;
  while ((entry = readdir(dir)) != NULL) {
    if (strcmp(entry->d_name, ".") != 0 && strcmp(entry->d_name, "..") != 0) entries++;
  }
  closedir(dir);
  return entries;
}

/* No staging directory left beside `path`: a mode-setting listen creates one
 * there and removes it again, whichever way the attempt ended. */
static void scr_net_test_assert_no_staging(const char *path) {
  DIR *dir = opendir(path);
  assert(dir != NULL);
  struct dirent *entry;
  while ((entry = readdir(dir)) != NULL)
    assert(strncmp(entry->d_name, SCR_NET_UNIX_STAGE, 4) != 0); /* the ".scr" prefix */
  closedir(dir);
}

/* server.listen({ path, readableAll, writableAll }): Node's options form,
 * the only one that reaches the chmod. */
static void scr_net_test_listen(ScrNetServer *s, const char *path, bool readable_all,
                                bool writable_all) {
  ScrStr *name = scr_str_new(path, strlen(path));
  ScrDyn *opts = scr_dyn_new_obj();
  scr_dyn_obj_set(opts, "path", 4, scr_dyn_new_str(name));
  if (readable_all) scr_dyn_obj_set(opts, "readableAll", 11, scr_dyn_new_bool(true));
  if (writable_all) scr_dyn_obj_set(opts, "writableAll", 11, scr_dyn_new_bool(true));
  scr_str_release(name);
  scr_net_listen_dyn(s, opts, NULL, NULL, 1, NULL, NULL, NULL);
  scr_dyn_release(opts);
}

/* A `port` accessor the bag's owner installed: the setter records the write
 * it is handed and the getter keeps answering its own value. */
static int port_writes;
static double port_written = -1;
static ScrDyn *port_setter(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  port_writes++;
  if (argc >= 1 && args[0] != NULL && args[0]->kind == SCR_DYN_NUM) port_written = args[0]->v.num;
  return NULL;
}
static ScrDyn *port_getter(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  /* A null port is what makes the runtime pick one, exactly as it does for a
   * data member holding null. */
  return scr_dyn_new_null();
}
static ScrDyn *native_thunk(ScrDynThunk thunk, const char *name) {
  ScrClosure *closure = scr_closure_new(NULL, 0);
  return scr_dyn_new_func(closure, thunk, 1, "native:test", name);
}

/* server.listen({ port: null }): Node writes the port it picked back into the
 * caller's options before it binds, so a data member reads 0 afterwards. */
static void scr_net_test_listen_null_port(void) {
  ScrNetServer *s = scr_net_create_server(NULL, NULL);
  assert(s != NULL);
  ScrDyn *opts = scr_dyn_new_obj();
  scr_dyn_obj_set(opts, "port", 4, scr_dyn_new_null());
  scr_net_listen_dyn(s, opts, NULL, NULL, 1, NULL, NULL, NULL);
  ScrDyn *after = scr_dyn_obj_get(opts, "port", 4);
  bool wrote_zero = after != NULL && after->kind == SCR_DYN_NUM && after->v.num == 0;
  printf("listen null port writes 0 into the caller's options: %s\n",
         wrote_zero ? "ok" : "FAILED");
  fflush(stdout);
  scr_dyn_release(after);
  scr_dyn_release(opts);
  scr_net_server_close_direct(s, NULL);
  scr_net_server_release(s);
  assert(wrote_zero);
}

/* The setter updates what the getter answers: the readback has to run the
 * getter, or listen reads the accessor's stored entry (empty) and rejects
 * options Node accepts. */
static ScrDyn *port_getter_after_write(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  return port_writes > 0 ? scr_dyn_new_num(0) : scr_dyn_new_null();
}

static void scr_net_test_listen_null_port_setter_updates_getter(void) {
  ScrNetServer *s = scr_net_create_server(NULL, NULL);
  assert(s != NULL);
  ScrDyn *opts = scr_dyn_new_obj();
  scr_dyn_obj_set_accessor(opts, "port", 4, native_thunk(port_getter_after_write, "port"),
                           native_thunk(port_setter, "port"));
  port_writes = 0;
  port_written = -1;
  scr_net_listen_dyn(s, opts, NULL, NULL, 1, NULL, NULL, NULL);
  bool accepted = !scr_exc_pending();
  printf("listen null port reads the port back through its getter: %s\n",
         accepted ? "ok" : "FAILED");
  fflush(stdout);
  if (scr_exc_pending()) scr_exc_clear();
  scr_dyn_release(opts);
  scr_net_server_close_direct(s, NULL);
  scr_net_server_release(s);
  assert(accepted);
}

/* A read-only port member: Node's assignment fails, and listen reports that
 * failure rather than binding the pipe path the same options also carry. */
static void scr_net_test_listen_null_port_readonly(void) {
  ScrNetServer *s = scr_net_create_server(NULL, NULL);
  assert(s != NULL);
  ScrDyn *opts = scr_dyn_new_obj();
  ScrStr *path = scr_str_new("/tmp/scriptc-net-ro", 19);
  scr_dyn_obj_set(opts, "path", 4, scr_dyn_new_str(path));
  scr_str_release(path);
  ScrStr *port_key = scr_str_new("port", 4);
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_new_null());
  scr_dyn_obj_set(descriptor, "writable", 8, scr_dyn_new_bool(false));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(false));
  ScrDyn *defined = scr_dyn_define_property(opts, scr_dyn_new_str(port_key), descriptor);
  assert(defined != NULL && !scr_exc_pending());
  scr_dyn_release(defined);
  scr_dyn_release(descriptor);
  scr_str_release(port_key);
  scr_net_listen_dyn(s, opts, NULL, NULL, 1, NULL, NULL, NULL);
  bool refused = scr_exc_pending();
  printf("listen null port refuses a read-only port: %s\n", refused ? "ok" : "FAILED");
  fflush(stdout);
  if (refused) scr_exc_clear();
  scr_dyn_release(opts);
  scr_net_server_close_direct(s, NULL);
  scr_net_server_release(s);
  assert(refused);
}

/* The same write on a bag whose `port` is an accessor runs the setter the
 * owner installed — the property is assigned to, not replaced — so the getter
 * still answers what it did, and the runtime then rejects the options the way
 * Node's validation does once it reads the getter's answer back. */
static void scr_net_test_listen_null_port_accessor(void) {
  ScrNetServer *s = scr_net_create_server(NULL, NULL);
  assert(s != NULL);
  ScrDyn *opts = scr_dyn_new_obj();
  scr_dyn_obj_set_accessor(opts, "port", 4, native_thunk(port_getter, "port"),
                           native_thunk(port_setter, "port"));
  port_writes = 0;
  port_written = -1;
  scr_net_listen_dyn(s, opts, NULL, NULL, 1, NULL, NULL, NULL);
  /* Reading through the accessor: a store into the entry would have replaced
   * it with a data member answering 0. */
  ScrDyn *after = scr_dyn_option_read(opts, "port", 4);
  bool ran_setter = port_writes == 1 && port_written == 0;
  bool kept_accessor = after != NULL && after->kind == SCR_DYN_NULL;
  printf("listen null port runs the setter and keeps the accessor: %s (writes %d, value %g)\n",
         ran_setter && kept_accessor ? "ok" : "FAILED", port_writes, port_written);
  fflush(stdout);
  if (scr_exc_pending()) scr_exc_clear();
  scr_dyn_release(after);
  scr_dyn_release(opts);
  scr_net_server_close_direct(s, NULL);
  scr_net_server_release(s);
  assert(ran_setter);
  assert(kept_accessor);
}

int main(void) {
  scr_net_install();
  scr_net_test_listen_null_port();
  scr_net_test_listen_null_port_accessor();
  scr_net_test_listen_null_port_setter_updates_getter();
  scr_net_test_listen_null_port_readonly();
  char dir[] = "/tmp/scriptc-net-chmod-XXXXXX";
  assert(mkdtemp(dir) != NULL);
  char path[sizeof dir + 8];
  int path_len = snprintf(path, sizeof path, "%s/s", dir);
  assert(path_len > 0);

  /* A chmod that fails once bind() has created the file: the file goes with
   * the descriptor, the chmod's errno is the error, and nothing is deferred
   * as a 'listen' failure. The error reads the errno itself, so a chmod the
   * filesystem refuses with EIO or EROFS keeps that errno's code and message
   * instead of reading as unknown; an errno libuv's map does not name keeps
   * its number as Node's "Unknown system error" code. */
  {
    static const struct {
      int err;
      const char *name; /* NULL: no map row, so Node spells the errno instead */
      int uv_errno;
    } failures[] = {
      {EPERM, "EPERM", SCR_NODE_UV__EPERM},
      {EIO, "EIO", SCR_NODE_UV__EIO},
      {EROFS, "EROFS", SCR_NODE_UV__EROFS},
#ifdef EDQUOT
      {EDQUOT, NULL, -EDQUOT},
#endif
    };
    for (size_t i = 0; i < sizeof failures / sizeof failures[0]; i++) {
      ScrNetServer *s = scr_net_create_server(NULL, NULL);
      scr_net_test_mode_calls = 0;
      scr_net_test_mode_errno = failures[i].err;
      scr_net_test_listen(s, path, true, false);
      scr_net_test_mode_errno = 0;
      assert(scr_net_test_mode_calls == 1);
      assert(scr_exc_pending());
      ScrError *error = scr_net_test_error();
      char unnamed[48];
      const char *name = failures[i].name;
      if (name == NULL) {
        snprintf(unnamed, sizeof unnamed, "Unknown system error %d", failures[i].uv_errno);
        name = unnamed;
      }
      char expected[64];
      int expected_len = snprintf(expected, sizeof expected, "uv_pipe_chmod %s", name);
      assert(expected_len > 0 && error->message->len == (size_t)expected_len);
      assert(memcmp(error->message->data, expected, (size_t)expected_len) == 0);
      assert(error->code != NULL && strcmp(error->code->data, name) == 0);
      assert(error->system_call != NULL && strcmp(error->system_call->data, "uv_pipe_chmod") == 0);
      assert(error->system_errno == failures[i].uv_errno);
      assert(error->errno_order);
      scr_exc_clear();
      assert(access(path, F_OK) != 0);
      assert(!s->listening);
      assert(s->fd == -1);
      assert(s->pending_err == NULL);
      assert(!s->in_registry);
      scr_net_server_release(s);
    }
    printf("a failed post-bind chmod removes the socket file and throws its errno\n");
  }

  /* The chmod itself, unstubbed: each option pair lands Node's mode on the
   * bound file, the server listens, and its ordinary close removes the file. */
  {
    static const struct {
      bool readable, writable;
      mode_t mode;
    } modes[] = {{true, false, 0444}, {false, true, 0222}, {true, true, 0666}};
    for (size_t i = 0; i < sizeof modes / sizeof modes[0]; i++) {
      ScrNetServer *s = scr_net_create_server(NULL, NULL);
      scr_net_test_mode_calls = 0;
      scr_net_test_mode_value = 0;
      scr_net_test_mode_flags = -1;
      scr_net_test_listen(s, path, modes[i].readable, modes[i].writable);
      assert(!scr_exc_pending());
      assert(scr_net_test_mode_calls == 1);
      assert(scr_net_test_mode_value == modes[i].mode);
      assert(scr_net_test_mode_flags == AT_SYMLINK_NOFOLLOW);
      assert(s->listening);
      assert(s->fd >= 0);
      assert(scr_net_test_file_mode(path) == modes[i].mode);
      scr_net_server_close(s, NULL);
      assert(access(path, F_OK) != 0);
      scr_net_server_release(s);
    }
    printf("a successful post-bind chmod listens with Node's mode, and close removes the file\n");
  }

  /* mkdirat(2) filters the staging directory's 0700 through the process
   * umask, so umask 0200 creates it 0500: readable and searchable, but not
   * writable, which makes a bind() inside it fail with EACCES. The descriptor
   * that pins the verified stage is chmod'ed back to 0700 before the bind, so
   * the listen comes up at Node's mode and the stage is removable after the
   * ordinary close. */
  {
    mode_t saved = umask(0200);
    ScrNetServer *s = scr_net_create_server(NULL, NULL);
    scr_net_test_mode_calls = 0;
    scr_net_test_mode_value = 0;
    scr_net_test_listen(s, path, true, true);
    assert(!scr_exc_pending());
    assert(scr_net_test_mode_calls == 1);
    assert(scr_net_test_mode_value == 0666);
    assert(s->listening);
    assert(s->fd >= 0);
    assert(scr_net_test_file_mode(path) == 0666);
    scr_net_server_close(s, NULL);
    assert(access(path, F_OK) != 0);
    assert(scr_net_test_dir_entries(dir) == 0); /* the stage was writable and so removable */
    scr_net_server_release(s);
    assert(umask(saved) == 0200);
    printf("umask 0200 cannot keep the stage directory from binding\n");
  }

  /* A destination that fills sun_path exactly, with both options: the socket
   * appears under the full name at Node's mode and takes a client, and close
   * removes it. The staged socket a mode-setting listen binds lives beside the
   * destination, so the full-width destination itself never has to fit in an
   * address. */
  {
    size_t max = sizeof(((struct sockaddr_un *)0)->sun_path);
    size_t dir_chars = strlen(dir);
    size_t prefix = dir_chars + 1; /* the directory and its slash */
    assert(prefix < max);
    char full[sizeof dir + 128];
    memcpy(full, dir, dir_chars);
    full[dir_chars] = '/';
    memset(full + prefix, 's', max - prefix);
    full[max] = '\0';
    assert(strlen(full) == max);

    ScrNetServer *s = scr_net_create_server(NULL, NULL);
    scr_net_test_mode_calls = 0;
    scr_net_test_mode_value = 0;
    scr_net_test_listen(s, full, true, true);
    assert(!scr_exc_pending());
    assert(scr_net_test_mode_calls == 1);
    assert(scr_net_test_mode_value == 0666);
    assert(s->listening);
    assert(s->fd >= 0);
    assert(scr_net_test_file_mode(full) == 0666);

    struct sockaddr_un addr;
    assert(scr_net_unix_addr_bytes(full, max, &addr));
    int client = (int)socket(AF_UNIX, SOCK_STREAM, 0);
    assert(client >= 0);
    assert(connect(client, (struct sockaddr *)&addr, sizeof addr) == 0);
    close(client);

    scr_net_server_close(s, NULL);
    assert(access(full, F_OK) != 0);
    scr_net_server_release(s);
    printf("a full-width destination listens and takes a client at Node's mode\n");
  }

  /* A destination whose directory leaves no room in sun_path for a staged
   * name beside it. The socket is bound through a descriptor-relative name of
   * the staging directory, which stays short whatever the directory's length,
   * so the listen comes up at Node's mode and close removes the file without
   * leaving the staging directory behind. */
  {
    char up[sizeof dir + 64];
    char deep[sizeof dir + 128];
    assert(snprintf(up, sizeof up, "%s/%s", dir, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa") > 0);
    assert(snprintf(deep, sizeof deep, "%s/%s", up, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb") > 0);
    assert(strlen(deep) + sizeof SCR_NET_UNIX_STAGE + 1 >
           sizeof(((struct sockaddr_un *)0)->sun_path));
    assert(mkdir(up, 0700) == 0);
    assert(mkdir(deep, 0700) == 0);
    char deep_path[sizeof deep + 8];
    assert(snprintf(deep_path, sizeof deep_path, "%s/s", deep) > 0);
    assert(strlen(deep_path) <= sizeof(((struct sockaddr_un *)0)->sun_path));

    ScrNetServer *s = scr_net_create_server(NULL, NULL);
    /* readableAll alone leaves the socket without write bits, which Linux
     * refuses to connect through, so the mode is read back from the file. */
    scr_net_test_mode_calls = 0;
    scr_net_test_mode_value = 0;
    scr_net_test_mkdirat_calls = 0;
    scr_net_test_listen(s, deep_path, true, false);
    assert(!scr_exc_pending());
    assert(scr_net_test_mode_calls == 1);
    assert(scr_net_test_mode_value == 0444);
    assert(scr_net_test_mkdirat_calls == 1);
    assert(s->listening);
    assert(s->fd >= 0);
    assert(scr_net_test_file_mode(deep_path) == 0444);
    scr_net_server_close(s, NULL);
    assert(access(deep_path, F_OK) != 0);
    assert(scr_net_test_dir_entries(deep) == 0); /* no staging directory left */
    scr_net_server_release(s);

    /* Both options give 0666, which a client may connect through. */
    s = scr_net_create_server(NULL, NULL);
    scr_net_test_mode_calls = 0;
    scr_net_test_mode_value = 0;
    scr_net_test_listen(s, deep_path, true, true);
    assert(!scr_exc_pending());
    assert(scr_net_test_mode_calls == 1);
    assert(scr_net_test_mode_value == 0666);
    assert(s->listening);
    assert(scr_net_test_file_mode(deep_path) == 0666);

    struct sockaddr_un addr;
    assert(scr_net_unix_addr_bytes(deep_path, strlen(deep_path), &addr));
    int client = (int)socket(AF_UNIX, SOCK_STREAM, 0);
    assert(client >= 0);
    assert(connect(client, (struct sockaddr *)&addr, sizeof addr) == 0);
    close(client);

    scr_net_server_close(s, NULL);
    assert(access(deep_path, F_OK) != 0);
    assert(scr_net_test_dir_entries(deep) == 0);
    scr_net_server_release(s);
    assert(rmdir(deep) == 0);
    assert(rmdir(up) == 0);
    printf("a destination directory with no staging room still listens at Node's mode\n");
  }

  /* The staging directory is created as one bare name under the destination
   * directory's descriptor, never through a path. A creation the filesystem
   * refuses is the deferred 'listen' error, and the destination is untouched. */
  {
    ScrNetServer *s = scr_net_create_server(NULL, NULL);
    scr_net_test_mkdirat_calls = 0;
    scr_net_test_mkdirat_errno = EACCES;
    scr_net_test_listen(s, path, true, false);
    scr_net_test_mkdirat_errno = 0;
    assert(!scr_exc_pending());
    assert(scr_net_test_mkdirat_calls == 1);
    assert(strncmp(scr_net_test_mkdirat_name, ".scr", 4) == 0);
    assert(strlen(scr_net_test_mkdirat_name) == sizeof SCR_NET_UNIX_STAGE - 1);
    assert(strchr(scr_net_test_mkdirat_name, '/') == NULL);
    assert(!s->listening);
    assert(s->fd == -1);
    assert(s->pending_err != NULL);
    assert(s->pending_err->len > strlen("listen EACCES") &&
           memcmp(s->pending_err->data, "listen EACCES", strlen("listen EACCES")) == 0);
    assert(access(path, F_OK) != 0);
    assert(scr_net_test_dir_entries(dir) == 0);
    scr_net_server_release(s);
    printf("a staging directory that cannot be created defers its error and leaves nothing\n");
  }

  /* A staging directory the attempt made but cannot accept, because it grants
   * group or other access: the listen refuses it, and cleanup leaves the name
   * alone rather than remove a directory it cannot prove is its private one. */
  {
    char staged_path[sizeof dir + sizeof scr_net_test_mkdirat_name + 2];
    ScrNetServer *s = scr_net_create_server(NULL, NULL);
    scr_net_test_mkdirat_calls = 0;
    scr_net_test_mkdirat_force_mode = 0777;
    scr_net_test_listen(s, path, true, false);
    scr_net_test_mkdirat_force_mode = 0;
    assert(!scr_exc_pending());
    assert(scr_net_test_mkdirat_calls == 1);
    assert(strncmp(scr_net_test_mkdirat_name, ".scr", 4) == 0);
    assert(!s->listening);
    assert(s->fd == -1);
    assert(s->pending_err != NULL);
    assert(s->pending_err->len > strlen("listen EACCES") &&
           memcmp(s->pending_err->data, "listen EACCES", strlen("listen EACCES")) == 0);
    assert(access(path, F_OK) != 0);
    assert(snprintf(staged_path, sizeof staged_path, "%s/%s", dir, scr_net_test_mkdirat_name) > 0);
    struct stat st;
    assert(lstat(staged_path, &st) == 0 && S_ISDIR(st.st_mode));
    assert(scr_net_test_dir_entries(dir) == 1); /* the unaccepted directory remains */
    assert(rmdir(staged_path) == 0);
    scr_net_server_release(s);
    printf("a staging directory the attempt cannot accept is left in place\n");
  }

  /* A bind that creates nothing leaves nothing of its own to remove: an entry
   * answering to the staged socket name without being this attempt's socket
   * stays where it is, and the staging directory holding it stays too. */
  {
    char staged[sizeof dir + sizeof scr_net_test_mkdirat_name + 2];
    char staged_sock[sizeof staged + 2];
    ScrNetServer *s = scr_net_create_server(NULL, NULL);
    scr_net_test_mkdirat_calls = 0;
    scr_net_test_mkdirat_plant_sock = true;
    scr_net_test_mode_calls = 0;
    scr_net_test_listen(s, path, true, false);
    scr_net_test_mkdirat_plant_sock = false;
    assert(!scr_exc_pending());
    assert(scr_net_test_mkdirat_calls == 1);
    assert(scr_net_test_mode_calls == 0); /* the taken name failed the bind first */
    assert(!s->listening);
    assert(s->fd == -1);
    assert(s->pending_err != NULL);
    assert(s->pending_err->len > strlen("listen EADDRINUSE") &&
           memcmp(s->pending_err->data, "listen EADDRINUSE", strlen("listen EADDRINUSE")) == 0);
    assert(access(path, F_OK) != 0);
    assert(snprintf(staged, sizeof staged, "%s/%s", dir, scr_net_test_mkdirat_name) > 0);
    assert(snprintf(staged_sock, sizeof staged_sock, "%s/" SCR_NET_UNIX_STAGE_SOCK, staged) > 0);
    struct stat st;
    assert(lstat(staged_sock, &st) == 0 && S_ISREG(st.st_mode));
    char marker[sizeof SCR_NET_TEST_MARKER];
    int marker_fd = open(staged_sock, O_RDONLY | O_CLOEXEC);
    assert(marker_fd >= 0);
    ssize_t marked = read(marker_fd, marker, sizeof marker);
    assert(marked == (ssize_t)strlen(SCR_NET_TEST_MARKER));
    close(marker_fd);
    assert(memcmp(marker, SCR_NET_TEST_MARKER, (size_t)marked) == 0);
    assert(scr_net_test_dir_entries(staged) == 1); /* the entry the bind never made */
    assert(unlink(staged_sock) == 0);
    assert(rmdir(staged) == 0);
    assert(scr_net_test_dir_entries(dir) == 0);
    scr_net_server_release(s);
    printf("a bind that fails leaves an entry it did not create\n");
  }

  /* A destination directory that other users may write without the sticky bit
   * gives no guarantee that the staging name still answers with this attempt's
   * directory when cleanup looks it up again, so the name is left in place; the
   * staged socket itself still goes, removed through the descriptor that pins
   * the directory. The sticky mode /tmp uses keeps an entry its own creator
   * made, so a staging name in such a directory is removed as usual. */
  {
    char shared[sizeof dir + 16];
    char shared_sock[sizeof shared + 2];
    char sticky[sizeof dir + 16];
    char sticky_sock[sizeof sticky + 2];
    char staged[sizeof dir + sizeof scr_net_test_mkdirat_name + 2];
    assert(snprintf(shared, sizeof shared, "%s/shared", dir) > 0);
    assert(mkdir(shared, 0700) == 0);
    assert(chmod(shared, 0777) == 0);
    assert(snprintf(shared_sock, sizeof shared_sock, "%s/" SCR_NET_UNIX_STAGE_SOCK, shared) > 0);

    /* A mode change that fails: the staged socket goes, the staging name stays. */
    ScrNetServer *s = scr_net_create_server(NULL, NULL);
    scr_net_test_mode_errno = EIO;
    scr_net_test_listen(s, shared_sock, true, false);
    scr_net_test_mode_errno = 0;
    assert(scr_exc_pending());
    scr_exc_clear();
    assert(!s->listening);
    assert(s->fd == -1);
    assert(access(shared_sock, F_OK) != 0);
    assert(snprintf(staged, sizeof staged, "%s/%s", shared, scr_net_test_mkdirat_name) > 0);
    struct stat st;
    assert(lstat(staged, &st) == 0 && S_ISDIR(st.st_mode));
    assert(scr_net_test_dir_entries(staged) == 0); /* the socket went with the descriptor */
    assert(scr_net_test_dir_entries(shared) == 1); /* the name stayed */
    scr_net_server_release(s);
    assert(rmdir(staged) == 0);

    /* A listen that succeeds publishes the socket and leaves its staging name
     * beside it, again without anything inside. */
    s = scr_net_create_server(NULL, NULL);
    scr_net_test_listen(s, shared_sock, true, true);
    assert(!scr_exc_pending());
    assert(s->listening);
    assert(scr_net_test_file_mode(shared_sock) == 0666);
    assert(snprintf(staged, sizeof staged, "%s/%s", shared, scr_net_test_mkdirat_name) > 0);
    assert(lstat(staged, &st) == 0 && S_ISDIR(st.st_mode));
    assert(scr_net_test_dir_entries(staged) == 0);
    assert(scr_net_test_dir_entries(shared) == 2); /* the socket and the staging name */
    scr_net_server_close(s, NULL);
    assert(access(shared_sock, F_OK) != 0);
    scr_net_server_release(s);
    assert(rmdir(staged) == 0);
    assert(scr_net_test_dir_entries(shared) == 0);
    assert(rmdir(shared) == 0);

    /* The same destination with the sticky bit, as /tmp carries it. */
    assert(snprintf(sticky, sizeof sticky, "%s/sticky", dir) > 0);
    assert(mkdir(sticky, 0700) == 0);
    assert(chmod(sticky, 01777) == 0);
    assert(snprintf(sticky_sock, sizeof sticky_sock, "%s/" SCR_NET_UNIX_STAGE_SOCK, sticky) > 0);
    s = scr_net_create_server(NULL, NULL);
    scr_net_test_listen(s, sticky_sock, true, true);
    assert(!scr_exc_pending());
    assert(s->listening);
    assert(scr_net_test_dir_entries(sticky) == 1); /* the socket, no staging name */
    scr_net_server_close(s, NULL);
    assert(access(sticky_sock, F_OK) != 0);
    assert(scr_net_test_dir_entries(sticky) == 0);
    scr_net_server_release(s);
    assert(rmdir(sticky) == 0);
    printf("a shared destination directory keeps a staging name it cannot prove\n");
    printf("a sticky destination directory removes the staging name it created\n");
  }

  /* A drawn name already taken is drawn again, as mkdtemp(3) does: the first
   * answer is EEXIST and the listen succeeds on the next name. */
  {
    ScrNetServer *s = scr_net_create_server(NULL, NULL);
    scr_net_test_mkdirat_calls = 0;
    scr_net_test_mkdirat_eexist = 1;
    scr_net_test_mode_calls = 0;
    scr_net_test_listen(s, path, true, true);
    scr_net_test_mkdirat_eexist = 0;
    assert(!scr_exc_pending());
    assert(scr_net_test_mkdirat_calls == 2);
    assert(scr_net_test_mode_calls == 1);
    assert(s->listening);
    assert(scr_net_test_file_mode(path) == 0666);
    scr_net_server_close(s, NULL);
    assert(access(path, F_OK) != 0);
    scr_net_server_release(s);
    assert(scr_net_test_dir_entries(dir) == 0);
    printf("a taken staging name is drawn again\n");
  }

  /* A symlink standing where the socket would go: the occupied name is Node's
   * deferred EADDRINUSE, and the chmod never follows the link — the target
   * keeps its mode and the link is still a link. The one chmod the attempt
   * makes is on the staged socket. */
  {
    char target[sizeof dir + 32];
    char link_path[sizeof dir + 32];
    assert(snprintf(target, sizeof target, "%s/symlink-target", dir) > 0);
    assert(snprintf(link_path, sizeof link_path, "%s/symlink.sock", dir) > 0);
    int target_fd = open(target, O_CREAT | O_WRONLY, 0640);
    assert(target_fd >= 0);
    close(target_fd);
    assert(scr_net_test_fchmodat_real(AT_FDCWD, target, 0640, 0) == 0);
    assert(symlink(target, link_path) == 0);

    ScrNetServer *s = scr_net_create_server(NULL, NULL);
    scr_net_test_mode_calls = 0;
    scr_net_test_listen(s, link_path, true, true);
    assert(!scr_exc_pending());
    assert(!s->listening);
    assert(s->fd == -1);
    assert(scr_net_test_mode_calls == 1); /* the staged socket, never the link */
    assert(s->pending_err != NULL);
    assert(s->pending_err->len > strlen("listen EADDRINUSE") &&
           memcmp(s->pending_err->data, "listen EADDRINUSE", strlen("listen EADDRINUSE")) == 0);
    struct stat st;
    assert(lstat(link_path, &st) == 0);
    assert(S_ISLNK(st.st_mode));
    assert(scr_net_test_file_mode(target) == 0640);
    scr_net_server_release(s);
    assert(unlink(link_path) == 0);
    assert(unlink(target) == 0);

    /* A dangling link is refused the same way, and nothing is created through
     * it: the name it points at stays absent. */
    char dangling[sizeof dir + 32];
    assert(snprintf(dangling, sizeof dangling, "%s/dangling.sock", dir) > 0);
    assert(symlink("/nonexistent/scriptc-target", dangling) == 0);
    s = scr_net_create_server(NULL, NULL);
    scr_net_test_listen(s, dangling, false, true);
    assert(!scr_exc_pending());
    assert(!s->listening);
    assert(s->fd == -1);
    assert(s->pending_err != NULL);
    assert(s->pending_err->len > strlen("listen EADDRINUSE") &&
           memcmp(s->pending_err->data, "listen EADDRINUSE", strlen("listen EADDRINUSE")) == 0);
    assert(lstat(dangling, &st) == 0);
    assert(S_ISLNK(st.st_mode));
    assert(access("/nonexistent/scriptc-target", F_OK) != 0);
    scr_net_server_release(s);
    assert(unlink(dangling) == 0);
    printf("a symlink at the destination is EADDRINUSE and keeps its target's mode\n");
  }

  /* A name taken by an existing socket file: it is not this listen's to
   * remove, and its failure is the deferred 'error'. The chmod runs on the
   * staged socket, so publication is what finds the name taken. */
  {
    int live = (int)socket(AF_UNIX, SOCK_STREAM, 0);
    assert(live >= 0);
    struct sockaddr_un addr;
    memset(&addr, 0, sizeof addr);
    addr.sun_family = AF_UNIX;
    assert((size_t)path_len < sizeof addr.sun_path);
    memcpy(addr.sun_path, path, (size_t)path_len);
    assert(bind(live, (struct sockaddr *)&addr, sizeof addr) == 0);

    ScrNetServer *s = scr_net_create_server(NULL, NULL);
    scr_net_test_mode_calls = 0;
    scr_net_test_listen(s, path, true, false);
    assert(!scr_exc_pending());
    assert(scr_net_test_mode_calls == 1); /* the staged socket */
    assert(!s->listening);
    assert(s->pending_err != NULL);
    assert(s->pending_err->len > strlen("listen EADDRINUSE") &&
           memcmp(s->pending_err->data, "listen EADDRINUSE", strlen("listen EADDRINUSE")) == 0);
    assert(access(path, F_OK) == 0);
    scr_net_server_release(s);
    close(live);
    printf("a taken destination keeps the occupied socket file and defers its error\n");
  }

  /* A destination with no directory part stages in "./", beside the name in
   * the working directory. A trailing slash names no socket at all: Node's
   * bind stats the name first, so an existing entry there is EADDRINUSE and a
   * missing one keeps the bind's ENOENT, which the report gives as EACCES.
   * Neither leaves anything behind. */
  {
    char cwd[4096];
    assert(getcwd(cwd, sizeof cwd) != NULL);
    assert(chdir(dir) == 0);
    ScrNetServer *s = scr_net_create_server(NULL, NULL);
    scr_net_test_mode_calls = 0;
    scr_net_test_listen(s, "rel.sock", true, false);
    assert(!scr_exc_pending());
    assert(s->pending_err == NULL);
    assert(scr_net_test_mode_calls == 1);
    assert(s->listening);
    assert(scr_net_test_file_mode("rel.sock") == 0444);
    scr_net_server_close(s, NULL);
    assert(access("rel.sock", F_OK) != 0);
    scr_net_server_release(s);
    scr_net_test_assert_no_staging(".");
    assert(chdir(cwd) == 0);

    /* A trailing slash names no socket. bind() answers with what the name
     * holds: on Linux an entry of any kind is EADDRINUSE, while Darwin follows
     * the slash, so a regular file there is ENOTDIR and a dangling symlink is
     * its target's ENOENT. A missing name is its ENOENT (reported as EACCES),
     * and a non-directory parent is ENOTDIR. Nothing
     * below binds the destination in the staged mode, so its probe has to
     * answer the same, in either listen mode. A destination that fills
     * sun_path exactly ends in the slash, since its name plus one more byte
     * would not be an address; it keeps its entry's answer rather than
     * ENAMETOOLONG. */
    {
      size_t sun = sizeof ((struct sockaddr_un *)0)->sun_path;
      char slash[sizeof dir + 4];
      char file_slash[sizeof dir + 24];
      char dangling_slash[sizeof dir + 24];
      char child_slash[sizeof dir + 32];
      char missing_slash[sizeof dir + 24];
      char full_dir[sizeof dir + 112];
      char full_name[sizeof dir + 112];
      char full_missing[sizeof dir + 112];
      char fill[sizeof ((struct sockaddr_un *)0)->sun_path];

      assert(strlen(dir) + 3 <= sun);
      assert(snprintf(slash, sizeof slash, "%s/", dir) > 0);
      assert(snprintf(file_slash, sizeof file_slash, "%s/occupied/", dir) > 0);
      assert(snprintf(dangling_slash, sizeof dangling_slash, "%s/dangling/", dir) > 0);
      assert(snprintf(child_slash, sizeof child_slash, "%s/occupied/child/", dir) > 0);
      assert(snprintf(missing_slash, sizeof missing_slash, "%s/nope/", dir) > 0);

      char occupied[sizeof dir + 16];
      char dangling[sizeof dir + 16];
      assert(snprintf(occupied, sizeof occupied, "%s/occupied", dir) > 0);
      assert(snprintf(dangling, sizeof dangling, "%s/dangling", dir) > 0);
      int occupied_fd = open(occupied, O_CREAT | O_WRONLY, 0644);
      assert(occupied_fd >= 0);
      assert(close(occupied_fd) == 0);
      assert(symlink("/nonexistent/scriptc-target", dangling) == 0);

      memset(fill, 'L', sun - strlen(dir) - 2);
      fill[sun - strlen(dir) - 2] = '\0';
      assert(snprintf(full_name, sizeof full_name, "%s/%s", dir, fill) == (int)(sun - 1));
      assert(mkdir(full_name, 0700) == 0);
      assert(snprintf(full_dir, sizeof full_dir, "%s/", full_name) == (int)sun);
      memset(fill, 'M', sun - strlen(dir) - 2);
      fill[sun - strlen(dir) - 2] = '\0';
      assert(snprintf(full_missing, sizeof full_missing, "%s/%s/", dir, fill) == (int)sun);

      const struct {
        const char *path;
        const char *err;
      } cases[] = {
          {slash, "listen EADDRINUSE"},
#if defined(__APPLE__)
          {file_slash, "listen ENOTDIR"},
          {dangling_slash, "listen EACCES"},
#else
          {file_slash, "listen EADDRINUSE"},
          {dangling_slash, "listen EADDRINUSE"},
#endif
          {child_slash, "listen ENOTDIR"},
          {missing_slash, "listen EACCES"},
          {full_dir, "listen EADDRINUSE"},
          {full_missing, "listen EACCES"},
      };
      for (int mode = 0; mode < 2; mode++) {
        for (size_t i = 0; i < sizeof cases / sizeof cases[0]; i++) {
          ScrNetServer *taken = scr_net_create_server(NULL, NULL);
          scr_net_test_mode_calls = 0;
          scr_net_test_listen(taken, cases[i].path, mode == 1, false);
          assert(!scr_exc_pending());
          assert(!taken->listening);
          assert(taken->fd == -1);
          assert(scr_net_test_mode_calls == 0); /* the name is refused before staging */
          assert(taken->pending_err != NULL);
          assert(taken->pending_err->len > strlen(cases[i].err) &&
                 memcmp(taken->pending_err->data, cases[i].err, strlen(cases[i].err)) == 0);
          scr_net_server_release(taken);
          scr_net_test_assert_no_staging(dir);
        }
      }
      assert(unlink(occupied) == 0);
      assert(unlink(dangling) == 0);
      assert(rmdir(full_name) == 0);
    }
    printf("a name with no directory stages beside it, and a trailing slash names a directory\n");
  }

  /* scr_net_unix_chmod_staged never follows a symlink placed at the staged
   * socket name, and on supported non-Linux platforms fails closed when
   * AT_SYMLINK_NOFOLLOW is unavailable rather than retrying with flags 0. */
  {
    char stage_dir[sizeof dir + 32];
    char stage_sock[sizeof stage_dir + 16];
    char target[sizeof dir + 32];
    assert(snprintf(stage_dir, sizeof stage_dir, "%s/chmod-stage", dir) > 0);
    assert(snprintf(stage_sock, sizeof stage_sock, "%s/" SCR_NET_UNIX_STAGE_SOCK, stage_dir) > 0);
    assert(snprintf(target, sizeof target, "%s/chmod-target", dir) > 0);
    assert(mkdir(stage_dir, 0700) == 0);
    int target_fd = open(target, O_CREAT | O_WRONLY, 0640);
    assert(target_fd >= 0);
    assert(close(target_fd) == 0);
    assert(scr_net_test_fchmodat_real(AT_FDCWD, target, 0640, 0) == 0);
    assert(symlink(target, stage_sock) == 0);

    int stage_fd = open(stage_dir, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    assert(stage_fd >= 0);
    scr_net_test_mode_calls = 0;
    scr_net_test_mode_errno = 0;
    assert(scr_net_unix_chmod_staged(stage_fd, 0666) == -1);
    assert(scr_net_test_file_mode(target) == 0640);
    assert(unlink(stage_sock) == 0);

#if defined(__APPLE__) || defined(__FreeBSD__)
    int sock_fd = (int)socket(AF_UNIX, SOCK_STREAM, 0);
    assert(sock_fd >= 0);
    struct sockaddr_un sa;
    assert(scr_net_unix_addr_bytes(stage_sock, strlen(stage_sock), &sa));
    assert(bind(sock_fd, (struct sockaddr *)&sa, sizeof sa) == 0);
    scr_net_test_mode_calls = 0;
    scr_net_test_mode_flags = -1;
    scr_net_test_mode_errno = ENOTSUP;
    assert(scr_net_unix_chmod_staged(stage_fd, 0666) == -1);
    assert(errno == ENOTSUP);
    assert(scr_net_test_mode_calls == 1);
    assert(scr_net_test_mode_flags == AT_SYMLINK_NOFOLLOW);
    scr_net_test_mode_errno = 0;
    assert(close(sock_fd) == 0);
    assert(unlink(stage_sock) == 0);
#endif

    assert(close(stage_fd) == 0);
    assert(unlink(target) == 0);
    assert(rmdir(stage_dir) == 0);
    printf("staged chmod uses AT_SYMLINK_NOFOLLOW and refuses symlinks\n");
  }

  assert(unlink(path) == 0);
  assert(rmdir(dir) == 0);
  return 0;
}
