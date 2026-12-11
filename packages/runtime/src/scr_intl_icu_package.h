/* A data file ICU can be trusted with: the package header, its table of
 * contents, and where that table says the data lies. ICU itself reads a
 * package without validating it, and a truncated one faults inside the
 * library rather than returning an error, so the check has to happen here:
 * a file that fails it is refused by name, never handed to ICU.
 *
 * Layout (ICU 78): UDataInfo at 0 (headerSize, magic 0xda27, format
 * "icud"), then the ToC: an int32 count, then count entries of eight bytes
 * (nameOffset, dataOffset), then the data. Every pointer must land strictly
 * inside the file -- an entry that starts at the file's own end can only be
 * crafted or truncated -- and the last entry's data must sit within a few
 * kilobytes of the end, which is what a file cut short breaks. */
#ifndef SCR_INTL_ICU_PACKAGE_H
#define SCR_INTL_ICU_PACKAGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

static inline bool scr_intl_icu_package_sane(const unsigned char *p, size_t size) {
  if (size < 65536) return false;
  if (p[2] != 0xda || p[3] != 0x27) return false; /* ICU's data magic */
  size_t header = (size_t)p[0] | ((size_t)p[1] << 8);
  if (header < 20 || header + 4 > size) return false;
  const unsigned char *toc = p + header;
  int32_t count = (int32_t)((uint32_t)toc[0] | ((uint32_t)toc[1] << 8) |
                            ((uint32_t)toc[2] << 16) | ((uint32_t)toc[3] << 24));
  if (count <= 0 || count > 100000) return false;
  if (header + 4 + (size_t)count * 8 > size) return false;
  uint64_t furthest = 0;
  for (int32_t i = 0; i < count; i++) {
    const unsigned char *e = toc + 4 + (size_t)i * 8;
    uint32_t name = (uint32_t)e[0] | ((uint32_t)e[1] << 8) | ((uint32_t)e[2] << 16) |
                    ((uint32_t)e[3] << 24);
    uint32_t data = (uint32_t)e[4] | ((uint32_t)e[5] << 8) | ((uint32_t)e[6] << 16) |
                    ((uint32_t)e[7] << 24);
    /* Strictly inside: a pointer equal to the file size points at no byte,
     * which no whole package has (the last item's first byte is real data). */
    if (name >= size || data >= size) return false;
    if (data > furthest) furthest = data;
  }
  /* The last item's data sits within a few kilobytes of the end of a whole
   * package; a file cut short leaves that pointer beyond its own last byte
   * (caught above) or shortens the tail the table still claims. */
  return furthest <= (uint64_t)size && (uint64_t)size - furthest <= 4096;
}

#endif /* SCR_INTL_ICU_PACKAGE_H */
