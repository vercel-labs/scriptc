/* The kernel's struct statx (include/uapi/linux/stat.h), which libuv reads
 * stat results through: unlike the classic struct stat it also reports the
 * creation time. The sync stat path (scr_lib.c) and the off-main-thread one
 * (scr_fsp_async.c) share it so both answer the same birthtime. */
#ifndef SCR_STATS_STATX_H
#define SCR_STATS_STATX_H

#include <stdint.h>
#if defined(__linux__)
#include <sys/syscall.h>
#endif

#if defined(__linux__) && defined(SYS_statx)
typedef struct {
  int64_t tv_sec;
  uint32_t tv_nsec;
  int32_t reserved;
} ScrStatxTime;

typedef struct {
  uint32_t mask;
  uint32_t blksize;
  uint64_t attributes;
  uint32_t nlink;
  uint32_t uid;
  uint32_t gid;
  uint16_t mode;
  uint16_t spare0;
  uint64_t ino;
  uint64_t size;
  uint64_t blocks;
  uint64_t attributes_mask;
  ScrStatxTime atime, btime, ctime, mtime;
  uint32_t rdev_major, rdev_minor;
  uint32_t dev_major, dev_minor;
  uint64_t spare[14];
} ScrStatx;

_Static_assert(sizeof(ScrStatx) == 256, "struct statx is 256 bytes");

/* glibc's and musl's makedev encoding, which libuv applies to statx. */
static inline uint64_t scr_stats_makedev(uint64_t major, uint64_t minor) {
  return ((major & 0xfffff000u) << 32) | ((major & 0xfffu) << 8) |
         ((minor & 0xffffff00u) << 12) | (minor & 0xffu);
}

/* STATX_BASIC_STATS | STATX_BTIME: every field the classic struct stat
 * carries, plus the creation time. */
#define SCR_STATX_BASIC_WITH_BTIME 0xfffu
#endif

#endif
