// @env: LC_ALL=zh-hant-tw,LANG=C
console.log(navigator.language);
console.log(navigator.languages.length, navigator.languages[0] === navigator.language);
console.log(Object.isFrozen(navigator.languages), navigator.languages === navigator.languages);
