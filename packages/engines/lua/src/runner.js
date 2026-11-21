/**
 * Run Lua source under fengari (Lua 5.3 in JS) and capture print output.
 * Used by the verification harness — semantic drift = P0 bug.
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { lua, lauxlib, lualib, to_luastring, to_jsstring } = require('fengari');

/**
 * @param {string} src lua source
 * @param {object} [opts] { globals: string[] extra global names to predefine }
 * @returns {{ ok: boolean, output: string, error: string|null }}
 */
export function runLua(src, opts = {}) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  let output = '';
  // capture print via overriding global print
  const capture = `
    local _orig = print
    print = function(...)
      local parts = {}
      for i = 1, select('#', ...) do parts[#parts+1] = tostring(select(i, ...)) end
      _FF_OUT[#_FF_OUT+1] = table.concat(parts, '\\t')
    end
  `;
  lauxlib.luaL_dostring(L, to_luastring('_FF_OUT = {}'));

  if (lauxlib.luaL_dostring(L, to_luastring(capture)) !== lua.LUA_OK) {
    const msg = to_jsstring(lua.lua_tostring(L, -1));
    lua.lua_pop(L, 1);
    return { ok: false, output: '', error: `capture-setup: ${msg}` };
  }

  const rc = lauxlib.luaL_dostring(L, to_luastring(src));
  if (rc !== lua.LUA_OK) {
    const msg = to_jsstring(lua.lua_tostring(L, -1));
    lua.lua_pop(L, 1);
    return { ok: false, output: '', error: msg };
  }

  // read _FF_OUT table
  lua.lua_getglobal(L, '_FF_OUT');
  if (lua.lua_istable(L, -1)) {
    const len = lauxlib.luaL_len(L, -1);
    for (let i = 1; i <= len; i++) {
      lua.rawgeti ? null : null;
      lua.lua_pushinteger(L, i);
      lua.lua_gettable(L, -2);
      output += to_jsstring(lua.lua_tostring(L, -1)) + '\n';
      lua.lua_pop(L, 1);
    }
  }
  lua.lua_pop(L, 1);
  lua.lua_close(L);
  return { ok: true, output, error: null };
}
