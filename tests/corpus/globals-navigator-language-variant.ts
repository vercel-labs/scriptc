// @env: LC_ALL=ca_ES_VALENCIA,LANG=C
const language: string = navigator.language;
console.log(language, navigator.languages.length, navigator.languages[0] === language);
console.log(typeof language, language.length > 0, Object.isFrozen(navigator.languages));
