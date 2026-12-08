/* White-box Unix-socket listen path: what happens to the socket file bind()
 * created when a later step fails, and what a chmod failure reports.
 *
 * bind() is the step that creates the file, so the failures after it must
 * remove it and the failures before it must leave an unrelated file alone:
 * a listen({path, readableAll}) whose chmod fails removes the file, reports
 * the chmod's errno as Node's 'uv_pipe_chmod' throw (Node closes the handle
 * and throws there instead of deferring a bind-style 'listen' error), and
 * queues no 'error'; a listen that cannot bind because the name is taken
 * leaves the existing socket file in place and defers its 'listen' error.
 * chmod is a stub so the first case can fail it where the kernel would not;
 * it delegates to the real call otherwise, which the mode cases check. */
#undef NDEBUG
#include <assert.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

#include "scr_dyn.h"
#include "scr_error.h"
#include "scr_exception.h"
#include "scr_net.h"
#include "scr_string.h"

/* chmod as the cases below decide it: records the mode it was asked for and
 * fails with the errno they arm, so the post-bind failure path runs without
 * a filesystem that would refuse the call; every other case reaches the real
 * chmod through the pointer the stub starts with. */
static int (*scr_net_test_chmod_real)(const char *, mode_t) = chmod;
static int scr_net_test_chmod_calls;
static mode_t scr_net_test_chmod_mode;
static int scr_net_test_chmod_errno;
static int scr_net_test_chmod(const char *path, mode_t mode) {
  scr_net_test_chmod_calls++;
  scr_net_test_chmod_mode = mode;
  if (scr_net_test_chmod_errno != 0) {
    errno = scr_net_test_chmod_errno;
    return -1;
  }
  return scr_net_test_chmod_real(path, mode);
}
#define chmod scr_net_test_chmod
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
  scr_net_listen_dyn(s, opts, NULL, NULL, NULL, NULL, NULL);
  scr_dyn_release(opts);
}

int main(void) {
  scr_net_install();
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
      scr_net_test_chmod_calls = 0;
      scr_net_test_chmod_errno = failures[i].err;
      scr_net_test_listen(s, path, true, false);
      scr_net_test_chmod_errno = 0;
      assert(scr_net_test_chmod_calls == 1);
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
      scr_net_test_chmod_calls = 0;
      scr_net_test_chmod_mode = 0;
      scr_net_test_listen(s, path, modes[i].readable, modes[i].writable);
      assert(!scr_exc_pending());
      assert(scr_net_test_chmod_calls == 1);
      assert(scr_net_test_chmod_mode == modes[i].mode);
      assert(s->listening);
      assert(s->fd >= 0);
      assert(scr_net_test_file_mode(path) == modes[i].mode);
      scr_net_server_close(s, NULL);
      assert(access(path, F_OK) != 0);
      scr_net_server_release(s);
    }
    printf("a successful post-bind chmod listens with Node's mode, and close removes the file\n");
  }

  /* A bind that fails because the name is taken: the existing socket file is
   * not this listen's to remove, and its failure is the deferred 'error'. */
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
    scr_net_test_chmod_calls = 0;
    scr_net_test_listen(s, path, true, false);
    assert(!scr_exc_pending());
    assert(scr_net_test_chmod_calls == 0);
    assert(!s->listening);
    assert(s->pending_err != NULL);
    assert(s->pending_err->len > strlen("listen EADDRINUSE") &&
           memcmp(s->pending_err->data, "listen EADDRINUSE", strlen("listen EADDRINUSE")) == 0);
    assert(access(path, F_OK) == 0);
    scr_net_server_release(s);
    close(live);
    printf("a failed bind keeps the occupied socket file and defers its error\n");
  }

  assert(unlink(path) == 0);
  assert(rmdir(dir) == 0);
  return 0;
}
