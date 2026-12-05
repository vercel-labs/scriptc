// A library whose code casts a checked-dynamic record and runs instanceof on
// a checked-dynamic value: the program links scr_decl_adopt.c (declAdopt) and
// scr_dyn_class_test.c (classTestPrototype). The archive must carry both
// units or an embedder's link fails on scr_dyn_decl_adopt and
// scr_dyn_class_test_prototype.
const dynamicValue: any = JSON.parse('{"field":"cast-ok","n":1}');

export function castField(): string {
  const record = dynamicValue as { field: string };
  return record.field;
}

class Marker {}

const markerClass: any = Marker;

export function isMarker(): boolean {
  return dynamicValue instanceof markerClass;
}
