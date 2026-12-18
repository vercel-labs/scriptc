function factory() {
  /** @param {{ ready: boolean, legacy: number }} config */
  return config => config.ready;
}

export const open = factory();
