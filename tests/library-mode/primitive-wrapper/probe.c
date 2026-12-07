#include <stdio.h>
extern void wrap_init(void);
extern double wrap_count_keys(const char *value);
int main(void) {
  wrap_init();
  printf("%.0f\n", wrap_count_keys("\"abc\""));
  return 0;
}
