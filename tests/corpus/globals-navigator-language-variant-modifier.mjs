// @env: LC_ALL=de_DE.UTF-8@1901,LANG=C
console.log(navigator.language);
console.log(navigator.languages.length, navigator.languages[0] === navigator.language);
console.log(navigator.language.length > 0, Object.isFrozen(navigator.languages));
