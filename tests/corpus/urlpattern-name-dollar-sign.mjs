// URLPattern tokenizing: "$" is a name code point in a :name group, both as
// the first character and after it, so the name keeps the "$" and does not
// stop there.
function t(label, pattern, pathname) {
  const result = pattern.exec({ pathname });
  console.log(label, pattern.test({ pathname }), JSON.stringify(result && result.pathname.groups));
}

const dollar = new URLPattern({ pathname: "/:foo$bar" });
t("dollar name", dollar, "/hello");

const dollarDigit = new URLPattern({ pathname: "/:a$1/b" });
t("dollar digit", dollarDigit, "/x/b");
t("dollar digit miss", dollarDigit, "/x");

const dollarEnd = new URLPattern({ pathname: "/:a$" });
t("dollar end", dollarEnd, "/q");

const dollars = new URLPattern({ pathname: "/:a$b$c" });
t("repeated dollars", dollars, "/z");

const dollarFirst = new URLPattern({ pathname: "/:$a" });
t("dollar first", dollarFirst, "/x");
