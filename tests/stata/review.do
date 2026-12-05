version 16.0
clear all
set more off
* Launch from the repository root or edit data_root.
local data_root "tests/stata/fixtures"
import excel using "`data_root'/indonesia-bop-2015-2024.xlsx", sheet("国际收支表") cellrange(A2:AD11) clear
rename (A B C D E F G H I J K L M N O P Q R S T U V W X Y Z AA AB AC AD) ///
       (v1 current_account v3 v4 v5 v6 v7 v8 v9 v10 v11 v12 v13 v14 v15 v16 v17 v18 v19 v20 v21 v22 v23 v24 v25 v26 v27 v28 v29 v30)
capture confirm string variable v1
if !_rc destring v1, replace
generate byte grp = floor((v1 - 2015)/2) + 1
format current_account %12.2f
label variable current_account "经常账户余额（百万美元）"

regress current_account v3 v6
estat hettest
estat hettest, iid
estat hettest, fstat
estat vif
estat ovtest
estat ic
estimates store ols
predict double xb, xb
predict double residual, residuals
predict double mean_se, stdp
generate double goods2 = 2*v3
regress current_account v3 goods2 v6, vce(robust)
estimates store hc1
estimates table ols hc1, b(%12.5f) se(%12.5f) p(%12.5f) stats(N r2)

tsset v1
gen double l_ca = L.current_account
gen double f_ca = F.current_account
pwcorr current_account l_ca f_ca, sig obs
correlate current_account l_ca f_ca
newey current_account v3 v6, lag(2)
ivregress 2sls current_account v6 (v3 = v4), vce(robust)
ivregress 2sls current_account v6 (v3 = v4), vce(cluster grp)

generate double trend = v1-2015
generate byte positive = current_account >= 0
logit positive trend
margins, at(trend=(1 4 7))
probit positive trend
margins, dydx(trend)

xtset grp v1
xtsum current_account
xtreg current_account v3 v6, fe vce(cluster grp)
areg current_account v3 v6, absorb(grp) vce(cluster grp)
xtreg current_account v3 v6, fe
estimates store fe1
xtreg current_account v3 v6, re
estimates store re1
xttest0
capture noisily hausman fe1 re1

bysort grp (v1): generate double cum_ca = sum(current_account)
by grp: generate byte group_n = _N
assert group_n == 2
preserve
collapse (mean) ca=current_account (count) n=current_account, by(grp)
list
restore
duplicates report grp
return list
