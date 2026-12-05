-- control flow
local function fib(n)
  if n < 2 then return n end
  return fib(n - 1) + fib(n - 2)
end
local fibs = {}
for i = 0, 10 do fibs[#fibs + 1] = fib(i) end
print(table.concat(fibs, " "))

local t = {}
for k, v in pairs({ a = 1, b = 2, c = 3 }) do t[#t + 1] = k .. "=" .. v end
table.sort(t)
print(table.concat(t, ","))

local i = 0
while true do
  i = i + 1
  if i > 5 then break end
end
print("while:", i)

repeat i = i - 1 until i == 0
print("repeat:", i)

local function classify(n)
  if n < 0 then return "neg"
  elseif n == 0 then return "zero"
  else return "pos" end
end
print(classify(-1), classify(0), classify(7))
