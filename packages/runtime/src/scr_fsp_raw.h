/* The plain-C shapes shared by the off-thread fs/promises job layer
 * (scr_fsp_async.c) and the loop-thread materializer (scr_lib.c): a stat
 * snapshot and a directory entry contain no RC pointers, so a worker may
 * fill them and the loop thread may consume them. */
#ifndef SCR_FSP_RAW_H
#define SCR_FSP_RAW_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Matches symlink ScrStats' payload fields after its refcount. */
enum {
  SCR_RAW_STATS_DEV,
  SCR_RAW_STATS_MODE,
  SCR_RAW_STATS_NLINK,
  SCR_RAW_STATS_UID,
  SCR_RAW_STATS_GID,
  SCR_RAW_STATS_RDEV,
  SCR_RAW_STATS_BLKSIZE,
  SCR_RAW_STATS_INO,
  SCR_RAW_STATS_SIZE,
  SCR_RAW_STATS_BLOCKS,
  SCR_RAW_STATS_FIELDS
};
enum {
  SCR_RAW_STATS_ATIME,
  SCR_RAW_STATS_MTIME,
  SCR_RAW_STATS_CTIME,
  SCR_RAW_STATS_BIRTHTIME
};

typedef struct {
  bool is_file;
  bool is_dir;
  bool is_symlink;
  uint64_t fields[SCR_RAW_STATS_FIELDS];
  int64_t sec[4];
  int64_t nsec[4];
} ScrRawStats;

typedef struct {
  char *raw; /* malloc-owned name bytes */
  size_t len;
  uint8_t kind; /* dt-like entry type, 0 unknown */
} ScrRawDirEntry;

/* The loop thread allocates the runtime ScrStats from a worker's snapshot
 * (scr_lib.c owns the layout). */
struct ScrStats;
struct ScrStats *scr_stats_from_raw(const ScrRawStats *raw);

#endif /* SCR_FSP_RAW_H */
