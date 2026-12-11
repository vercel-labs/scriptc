/* The darwin pack's data-file check (src/scr_intl_icu_package.h) over
 * synthetic packages: a whole one is accepted; an entry whose data starts at
 * the file's own end, one past it, a truncation, a bad magic and a too-small
 * file are all refused before ICU sees the bytes. */
#include <stdio.h>
#include <string.h>

#include "scr_intl_icu_package.h"

#define PACKAGE_SIZE 80000
static unsigned char file[PACKAGE_SIZE];

static void put16(unsigned char *p, unsigned value) {
  p[0] = (unsigned char)(value & 0xff);
  p[1] = (unsigned char)((value >> 8) & 0xff);
}

static void put32(unsigned char *p, unsigned value) {
  p[0] = (unsigned char)(value & 0xff);
  p[1] = (unsigned char)((value >> 8) & 0xff);
  p[2] = (unsigned char)((value >> 16) & 0xff);
  p[3] = (unsigned char)((value >> 24) & 0xff);
}

static void base(unsigned count) {
  memset(file, 0, sizeof file);
  put16(file, 32);
  file[2] = 0xda;
  file[3] = 0x27;
  put32(file + 32, count);
}

static void entry(unsigned index, unsigned nameOffset, unsigned dataOffset) {
  unsigned char *e = file + 32 + 4 + index * 8;
  put32(e, nameOffset);
  put32(e + 4, dataOffset);
}

int main(void) {
  int failures = 0;
  /* A whole package: names after the ToC, data near the end of the file. */
  base(2);
  entry(0, 52, 68);
  entry(1, 60, PACKAGE_SIZE - 100);
  if (!scr_intl_icu_package_sane(file, sizeof file)) {
    printf("a whole package was refused\n");
    failures++;
  }
  /* An entry whose data starts at the file's own end: crafted, refused. */
  entry(1, 60, PACKAGE_SIZE);
  if (scr_intl_icu_package_sane(file, sizeof file)) {
    printf("an entry at the file end was accepted\n");
    failures++;
  }
  /* Past the end: refused. */
  entry(1, 60, PACKAGE_SIZE + 1);
  if (scr_intl_icu_package_sane(file, sizeof file)) {
    printf("an entry past the file end was accepted\n");
    failures++;
  }
  /* A truncation: the table still claims data beyond the shortened file. */
  base(1);
  entry(0, 52, 68);
  if (scr_intl_icu_package_sane(file, PACKAGE_SIZE - 5000)) {
    printf("a truncated package was accepted\n");
    failures++;
  }
  /* A bad magic and a file too small to hold a package. */
  base(1);
  entry(0, 52, 68);
  file[2] = 0;
  if (scr_intl_icu_package_sane(file, sizeof file)) {
    printf("a bad magic was accepted\n");
    failures++;
  }
  if (scr_intl_icu_package_sane(file, 1000)) {
    printf("a too-small file was accepted\n");
    failures++;
  }
  if (failures != 0) return 1;
  printf("intl icu package checks passed\n");
  return 0;
}
