version 16.0
clear all
set more off
* Run from the repository root or edit data_root.
local data_root "tests/stata"
import delimited using "`data_root'/synthetic.csv", clear varnames(1) asdouble
set seed 12345
describe
misstable summarize
summarize y x z, detail
xtset id year
generate double x_lag = L.x
generate byte post = year >= 2003
regress y i.group##i.post x, vce(robust)
estimates store did
regress y x z, vce(cluster id)
estimates store cluster
estimates table did cluster, se stats(N r2)
xtreg y x z, fe
