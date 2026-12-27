/* scriptc runtime — directory-descriptor relative filesystem operations
 * (scr_fs_dir_at.c). A program that was handed a directory keeps the
 * descriptor it verified and reaches entries through it, so a component of
 * the path replaced by a link afterwards cannot redirect the read: the
 * descriptor, not the name, is the authority.
 *
 * POSIX only. Windows has no openat, so these entry points throw there and
 * the caller keeps whatever it did before. */
#ifndef SCR_FS_DIR_AT_H
#define SCR_FS_DIR_AT_H

#include "scr_lib.h"

/* A descriptor for `path` as a directory, with no link followed at its own
 * name and none in the components below it (O_DIRECTORY|O_NOFOLLOW), as f64
 * like fs.openSync. An open failure throws Node's fs error shape. */
double scr_fs_dir_open_nofollow(ScrStr *path);

/* A descriptor for `name` inside the directory `dirfd`, relative to the
 * descriptor and never following a link at the child's name. `flags` is the
 * frontend's portable mask, `mode` the parsed creation mode. */
double scr_fs_dir_open_child(double dirfd, ScrStr *name, double flags, double mode);

/* The names in the directory `dirfd`, in the order readdir answers them. */
ScrArr *scr_fs_dir_names(double dirfd);

/* The kind of the entry `name` inside `dirfd`, as fs.Dirent reports it: 1 for
 * a file, 2 for a directory, 3 for a link, and 0 for anything else. */
double scr_fs_dir_child_kind(double dirfd, ScrStr *name);

#endif
