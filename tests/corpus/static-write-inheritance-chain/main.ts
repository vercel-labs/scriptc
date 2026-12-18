// A 30-class inheritance chain whose base constructor is a dynamic class
// value: the static write's target classes are found by walking the
// reverse map of superclass edges once per class.
class B0 { static f = 0; }
class B1 extends B0 { static f = 1; }
class B2 extends B1 { static f = 2; }
class B3 extends B2 { static f = 3; }
class B4 extends B3 { static f = 4; }
class B5 extends B4 { static f = 5; }
class B6 extends B5 { static f = 6; }
class B7 extends B6 { static f = 7; }
class B8 extends B7 { static f = 8; }
class B9 extends B8 { static f = 9; }
class B10 extends B9 { static f = 10; }
class B11 extends B10 { static f = 11; }
class B12 extends B11 { static f = 12; }
class B13 extends B12 { static f = 13; }
class B14 extends B13 { static f = 14; }
class B15 extends B14 { static f = 15; }
class B16 extends B15 { static f = 16; }
class B17 extends B16 { static f = 17; }
class B18 extends B17 { static f = 18; }
class B19 extends B18 { static f = 19; }
class B20 extends B19 { static f = 20; }
class B21 extends B20 { static f = 21; }
class B22 extends B21 { static f = 22; }
class B23 extends B22 { static f = 23; }
class B24 extends B23 { static f = 24; }
class B25 extends B24 { static f = 25; }
class B26 extends B25 { static f = 26; }
class B27 extends B26 { static f = 27; }
class B28 extends B27 { static f = 28; }
class B29 extends B28 { static f = 29; }
const boxed: any = B0;
boxed.f = 7;
console.log(B0.f, B29.f, boxed.f);
