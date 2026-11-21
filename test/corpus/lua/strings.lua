-- strings & formatting
local s = "fox"
print(s:upper(), s .. "forge")
print(string.format("%s-%05d", "id", 42))
print(("a,b,c"):gmatch("[^,]+")() )
local parts = {}
for w in ("the quick fox"):gmatch("%a+") do parts[#parts + 1] = w end
print(table.concat(parts, "|"))
print(string.rep("ab", 3))
print(("%d%%"):format(99))
local hex = string.format("%x", 255)
print(hex)
print(("hello"):sub(2, 4))
print(("hello"):len())
