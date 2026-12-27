/* A shared object with no Node-API registration: the loader must refuse it
 * with Node's "Module did not self-register" ERR_DLOPEN_FAILED. */
int napi_fixture_empty = 0;
