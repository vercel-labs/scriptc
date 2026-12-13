/* new fs.Stats(dev, mode, nlink, uid, gid, rdev, blksize, ino, size,
 * blocks, atimeMs, mtimeMs, ctimeMs, birthtimeMs): Node's deprecated
 * constructor, which builds a snapshot from the numbers it is given.
 *
 * A unit of its own so a program that never constructs one keeps scr_lib.c's
 * link line: the report needs scr_async_dyn.c's deprecation flags and warning
 * queue, which the fsStatsBuilt feature links alongside. */
#include "scr_async.h"
#include "scr_runtime.h"
#include "scr_stats_private.h"

#include <math.h>

static SCR_TL bool scr_stats_built_warned = false;

/* JavaScript's ToUint32: the bit pattern `mode & S_IFMT` reads, so a negative
 * mode keeps the type bits Node sees (-32768 & 0xF000 is S_IFREG). */
static uint32_t scr_stats_built_mode(double mode) {
  if (!isfinite(mode)) return 0;
  double whole = trunc(mode);
  double bits = fmod(whole, 4294967296.0);
  if (bits < 0) bits += 4294967296.0;
  return (uint32_t)bits;
}

ScrStats *scr_fs_stats_built(double dev, double mode, double nlink, double uid, double gid,
                             double rdev, double blksize, double ino, double size, double blocks,
                             double atime_ms, double mtime_ms, double ctime_ms,
                             double birthtime_ms) {
  if (!scr_stats_built_warned && !scr_process_deprecation_flag_on(0)) {
    scr_stats_built_warned = true;
    static const char text[] = "fs.Stats constructor is deprecated.";
    ScrStr *message = scr_str_new(text, sizeof text - 1);
    ScrStr *code = scr_str_new("DEP0180", 7);
    ScrDyn *w = scr_warning_new(message, "DeprecationWarning", code);
    scr_warning_emit_deferred(w);
    scr_dyn_release(w);
    scr_str_release(code);
    scr_str_release(message);
  }
  ScrStatsBuilt *b = scr_mem_calloc(sizeof(ScrStatsBuilt));
  if (!b) scr_trap("scriptc: out of memory\n");
  ScrStats *s = &b->base;
  s->rc = 1;
  s->built = true;
  const double ints[SCR_STATS_FIELDS] = {dev,  mode,    nlink, uid,  gid,
                                         rdev, blksize, ino,   size, blocks};
  for (size_t i = 0; i < SCR_STATS_FIELDS; i++) {
    b->nums[i] = ints[i];
    s->fields[i] = ints[i] > 0 ? (uint64_t)ints[i] : 0;
  }
  s->fields[SCR_STATS_MODE] = scr_stats_built_mode(mode);
  const double ms[4] = {atime_ms, mtime_ms, ctime_ms, birthtime_ms};
  for (size_t i = 0; i < 4; i++) {
    b->nums[SCR_STATS_FIELDS + i] = ms[i];
    double sec = floor(ms[i] / 1000.0);
    s->sec[i] = (int64_t)sec;
    s->nsec[i] = (int64_t)llround((ms[i] - sec * 1000.0) * 1e6);
  }
  unsigned type = (unsigned)s->fields[SCR_STATS_MODE] & 0xF000u;
  s->is_file = type == 0x8000u;
  s->is_dir = type == 0x4000u;
  s->is_symlink = type == 0xA000u;
  return s;
}
