/* Driver preferences are kept on this device, including before sign-in. */
window.AFELanguage = (() => {
  'use strict';
  const storageKey = 'afe.live.language';
  const languages = [
    {code:'en', locale:'en-ZA', name:'English'},
    {code:'af', locale:'af-ZA', name:'Afrikaans'},
    {code:'xh', locale:'xh-ZA', name:'isiXhosa'},
    {code:'zu', locale:'zu-ZA', name:'isiZulu'},
    {code:'zh', locale:'zh-CN', name:'简体中文'}
  ];
  const match = tag => languages.find(language => language.code === String(tag || '').toLowerCase().split(/[-_]/)[0]);
  function saved() {
    try { return match(localStorage.getItem(storageKey))?.code || 'system'; }
    catch { return 'system'; }
  }
  let preference = saved();
  function current() {
    const explicit = match(preference);
    if (explicit) return explicit;
    for (const tag of [...(navigator.languages || []), navigator.language]) {
      const language = match(tag);
      if (language) return language;
    }
    return languages[0];
  }
  function translate(en, zh) {
    const language = current();
    if (en === 'en-ZA' && zh === 'zh-CN') return language.locale;
    if (en === 'en' && (zh === 'zh' || zh === 'zh-CN')) return language.code === 'zh' ? zh : language.code;
    if (language.code === 'zh') return zh;
    const catalog = window.AFE_DRIVER_LOCALES?.[language.code];
    return catalog && Object.hasOwn(catalog, en) ? catalog[en] : en;
  }
  function choose(value) {
    if (value !== 'system' && !languages.some(item => item.code === value)) return;
    preference = value;
    try {
      if (value === 'system') localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, value);
    } catch { /* Still applies for the lifetime of the tab. */ }
  }
  function control() {
    const choices = [{code:'system', name:translate('Use device language','跟随设备语言')}, ...languages];
    const options = choices.map(({code, name, locale}) =>
      '<option value="' + code + '"' + (locale ? ' lang="' + locale + '"' : '') +
      (code === preference ? ' selected' : '') + '>' + name + '</option>').join('');
    return '<label class="language-field"><span>' + translate('App language','应用语言') +
      '</span><select data-driver-language>' + options + '</select></label>';
  }
  return {current, translate, choose, control, preference:() => preference, sync:() => { preference = saved(); }, storageKey};
})();
