// @env: LC_ALL=zh_Hans_CN.UTF-8,LANG=C
const language: string = navigator.language;
console.log(language, navigator.languages.length, navigator.languages[0] === language);
console.log(Object.isFrozen(navigator.languages), navigator.languages === navigator.languages);
console.log(navigator.userAgent.split("/")[0], language.length, navigator.language === language);
