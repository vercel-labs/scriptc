/* The bridge ABI gate: a bridge from another revision is refused at load,
 * in both directions (the runtime's constant and the bridge's differ), so a
 * mismatched pairing fails cleanly instead of running with a wrong table. */
#include <stdbool.h>
#include <stdint.h>

#include "scr_node_bridge.h"

#include <stdio.h>

int main(void) {
  if (!scr_node_bridge_abi_ok(SCR_NODE_BRIDGE_ABI)) {
    fputs("the bridge's own ABI must be accepted\n", stderr);
    return 1;
  }
  if (scr_node_bridge_abi_ok(SCR_NODE_BRIDGE_ABI - 1) ||
      scr_node_bridge_abi_ok(SCR_NODE_BRIDGE_ABI + 1)) {
    fputs("a bridge from another revision must be refused\n", stderr);
    return 1;
  }
  if (SCR_NODE_BRIDGE_ABI < 22u) {
    fputs("the island signal-emit callback raised the ABI to 22\n", stderr);
    return 1;
  }
  puts("bridge ABI 22: own revision accepted, neighbours refused");
  return 0;
}
