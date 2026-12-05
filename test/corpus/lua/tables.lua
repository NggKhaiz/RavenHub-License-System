-- tables, methods, closures
local Account = {}
Account.__index = Account
function Account.new(bal)
  return setmetatable({ balance = bal }, Account)
end
function Account:deposit(n) self.balance = self.balance + n end
function Account:withdraw(n)
  if n > self.balance then error("overdraft") end
  self.balance = self.balance - n
end
function Account:report() return "bal=" .. self.balance end

local a = Account.new(100)
a:deposit(50)
a:withdraw(30)
print(a:report())

local function counter()
  local n = 0
  return function() n = n + 1 return n end
end
local c = counter()
c(); c()
print("counter:", c())

local pt = { x = 10, y = 20 }
print(pt.x + pt.y, pt["y"])
local nested = { inner = { deep = { value = 42 } } }
print(nested.inner.deep.value)
