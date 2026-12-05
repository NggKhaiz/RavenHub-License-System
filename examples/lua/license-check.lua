-- FOXFORGE example — license check (Lua / Roblox Luau).
--
-- Copy into a Roblox Script / ModuleScript. The same call shape works in
-- any Lua host that can POST JSON (LÖVE, Corona, plain Lua + curl sidecar).
--
-- Flow: POST /api/v1/validate → { valid, reason?, expires_at? }
-- For offline caching + anti-tamper, see sdk-lua ff.lua (FF.validate).

local HttpService = game:GetService("HttpService") -- Roblox
-- local http = require("socket.http")              -- other hosts: pick yours

local SERVER = "https://your-instance.example.com" -- your foxforge server
local SLUG = "my-app"                              -- app slug
local KEY = "FOX-0000000000000000-00000000"        -- key to check
local HWID = ("ab"):rep(32)                        --64 hex chars, stable per machine

local body = HttpService:JSONEncode({
  slug = SLUG,
  key = KEY,
  hwid = HWID,
})

-- Roblox:
local ok, res = pcall(function()
  return HttpService:PostAsync(SERVER .. "/api/v1/validate", body,
    Enum.HttpContentType.ApplicationJson, false)
end)

-- Other hosts (example with luasocket):
-- local ok, res = pcall(function()
--   local http = require("socket.http")
--   local ltn12 = require("ltn12")
--   local out = {}
--   local ok2, code = http.request({
--     url = SERVER .. "/api/v1/validate",
--     method = "POST",
--     headers = { ["Content-Type"] = "application/json" },
--     source = ltn12.source.string(body),
--     sink = ltn12.sink.table(out),
--   })
--   return table.concat(out)
-- end)

if not ok then
  print("[foxforge] server unreachable: " .. tostring(res))
  return false, "TRANSPORT"
end

local data = HttpService:JSONDecode(res)
if data.valid then
  print("[foxforge] VALID")
  return true, data.expires_at
end

print("[foxforge] NOT LICENSED: " .. tostring(data.reason or "invalid"))
return false, data.reason or "invalid"
