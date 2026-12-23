/* Unit tests for scr_fsp_async's checked read-buffer growth helper, streaming
 * ceiling probe, 2 GiB sparse-file rejection, and ERR_FS_FILE_TOO_LARGE error
 * materialization. */
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "scr_runtime.h"
#include "scr_stats_statx.h"
#include "scr_array.h"
#include "scr_bytes.h"
#include "scr_fsp_raw.h"
#include "scr_fsp_async.c"

static int check_growth_boundaries(void) {
  /* Basic doubling and small/zero caps. */
  if (scr_fsp_next_read_cap(0, 0) != 0) return 10;
  if (scr_fsp_next_read_cap(65536, 0) != 0) return 11;
  if (scr_fsp_next_read_cap(0, 128) != 128) return 12;
  if (scr_fsp_next_read_cap(0, SCR_FSP_MAX_READ_BYTES) != 65536) return 13;
  if (scr_fsp_next_read_cap(65536, SCR_FSP_MAX_READ_BYTES) != 131072) return 14;

  /* 2 GiB - 1 ceiling (Node's kIoMaxLength): clamp, never wrap to 0. */
  if (scr_fsp_next_read_cap((size_t)0x40000000u, SCR_FSP_MAX_READ_BYTES) != SCR_FSP_MAX_READ_BYTES)
    return 15;
  if (scr_fsp_next_read_cap(SCR_FSP_MAX_READ_BYTES - 1, SCR_FSP_MAX_READ_BYTES) !=
      SCR_FSP_MAX_READ_BYTES)
    return 16;
  if (scr_fsp_next_read_cap(SCR_FSP_MAX_READ_BYTES, SCR_FSP_MAX_READ_BYTES) != 0) return 17;

  /* wasm32 32-bit SIZE_MAX wrap boundary: 0x80000000 * 2 wrapped to 0 before. */
  size_t wasm32_max = (size_t)0xffffffffu;
  if (scr_fsp_next_read_cap((size_t)0x80000000u, wasm32_max) != wasm32_max) return 18;
  if (scr_fsp_next_read_cap(wasm32_max, wasm32_max) != 0) return 19;

  /* Host SIZE_MAX wrap boundary (64-bit on x64/arm64, 32-bit on wasm32). */
  if (scr_fsp_next_read_cap(SIZE_MAX / 2, SIZE_MAX) != (SIZE_MAX / 2) * 2) return 20;
  if (scr_fsp_next_read_cap(SIZE_MAX / 2 + 1, SIZE_MAX) != SIZE_MAX) return 21;
  if (scr_fsp_next_read_cap(SIZE_MAX, SIZE_MAX) != 0) return 22;
  return 0;
}

static int read_pipe_bytes(size_t payload_len, size_t max_bytes, int expected_err,
                           bool expected_too_large, uint64_t expected_size) {
  int fds[2];
  if (pipe(fds) != 0) return 30;
  uint8_t payload[512];
  if (payload_len > sizeof payload) {
    close(fds[0]);
    close(fds[1]);
    return 31;
  }
  for (size_t i = 0; i < payload_len; i++) payload[i] = (uint8_t)(i & 0xff);
  size_t off = 0;
  while (off < payload_len) {
    ssize_t n = write(fds[1], payload + off, payload_len - off);
    if (n <= 0) {
      close(fds[0]);
      close(fds[1]);
      return 32;
    }
    off += (size_t)n;
  }
  close(fds[1]);

  char fd_path[64];
  snprintf(fd_path, sizeof fd_path, "/dev/fd/%d", fds[0]);
  uint8_t *out = NULL;
  size_t out_len = 0;
  bool too_large = false;
  uint64_t size = 0;
  int err = scr_fsp_read_all_bounded(fd_path, max_bytes, &out, &out_len, &too_large, &size);
  close(fds[0]);

  if (err != expected_err) {
    free(out);
    return 33;
  }
  if (too_large != expected_too_large || size != expected_size) {
    free(out);
    return 34;
  }
  if (expected_err == 0) {
    if (out == NULL || out_len != payload_len ||
        (payload_len > 0 && memcmp(out, payload, payload_len) != 0)) {
      free(out);
      return 35;
    }
  } else if (out != NULL) {
    free(out);
    return 36;
  }
  free(out);
  return 0;
}

static int check_sparse_2gib_file(void) {
  char path[] = "/tmp/scr-fsp-2gib-XXXXXX";
  int fd = mkstemp(path);
  if (fd < 0) return 40;
  if (ftruncate(fd, (off_t)0x80000000LL) != 0) {
    close(fd);
    unlink(path);
    return 41;
  }
  close(fd);

  uint8_t *out = NULL;
  size_t out_len = 0;
  bool too_large = false;
  uint64_t size = 0;
  int err = scr_fsp_read_all(path, &out, &out_len, &too_large, &size);
  unlink(path);
  if (err != EFBIG || !too_large || size != 0x80000000ULL || out != NULL) {
    free(out);
    return 42;
  }
  return 0;
}

static int check_materialize_error_shape(void) {
  scr_init();
  ScrStr *path = scr_str_new("/tmp/huge.bin", 13);
  ScrFspJob *job = scr_fsp_job_new(SCR_FSP_READ_FILE, path, "readFile");
  scr_str_release(path);
  job->sub_mode = SCR_FSP_READ_BYTES;
  job->err = EFBIG;
  job->err_kind = SCR_FSP_ERR_FILE_TOO_LARGE;
  job->too_large_size = 0x80000000ULL;
  ScrPromise *p = scr_promise_retain(job->promise);
  scr_fsp_job_materialize(job);
  scr_fsp_job_destroy(job);

  if (scr_promise_is_pending(p) || !scr_promise_is_rejected(p)) {
    scr_promise_release(p);
    return 50;
  }
  scr_promise_mark_handled(p);
  ScrError *err = (ScrError *)scr_promise_payload_ref(p);
  if (err == NULL) {
    scr_promise_release(p);
    return 52;
  }
  const char *want_msg = "File size (2147483648) is greater than 2 GiB";
  bool ok = err->name != NULL && err->name->len == 10 &&
            memcmp(err->name->data, "RangeError", 10) == 0 && err->code != NULL &&
            err->code->len == 21 && memcmp(err->code->data, "ERR_FS_FILE_TOO_LARGE", 21) == 0 &&
            err->message != NULL && err->message->len == strlen(want_msg) &&
            memcmp(err->message->data, want_msg, strlen(want_msg)) == 0;
  scr_promise_payload_release(p, err);
  scr_promise_release(p);
  return ok ? 0 : 53;
}

int main(void) {
  int rc = check_growth_boundaries();
  if (rc != 0) return rc;
  /* Streaming pipe reads (non-regular fd): exact ceiling passes, +1 rejects. */
  if ((rc = read_pipe_bytes(0, 256, 0, false, 0)) != 0) return rc;
  if ((rc = read_pipe_bytes(255, 256, 0, false, 0)) != 0) return rc;
  if ((rc = read_pipe_bytes(256, 256, 0, false, 0)) != 0) return rc;
  if ((rc = read_pipe_bytes(257, 256, EFBIG, true, 257)) != 0) return rc;
  if ((rc = check_sparse_2gib_file()) != 0) return rc;
  if ((rc = check_materialize_error_shape()) != 0) return rc;
  puts("fs read growth bounds ok");
  return 0;
}
