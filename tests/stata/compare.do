version 16.0
clear all
set more off
* Run from the repository root. Optionally pass another directory containing synthetic.csv.
args fixture
if "`fixture'" == "" local fixture "tests/stata"
import delimited using "`fixture'/synthetic.csv", clear varnames(1) asdouble
tempname out
file open `out' using "`fixture'/actual-stata.csv", write text replace
file write `out' "model,key,i,j,value" _n

program define export_result
    args handle model
    tempname b v t stat
    matrix `t' = r(table)
    matrix `b' = e(b)
    matrix `v' = e(V)
    if "`model'" == "did" {
        local group = colnumb(`b', "1.group")
        local post = colnumb(`b', "1.post")
        local interaction = colnumb(`b', "1.group#1.post")
        local x = colnumb(`b', "x")
        local cons = colnumb(`b', "_cons")
        local positions `group' `post' `interaction' `x' `cons'
    }
    else {
        local positions
        forvalues j = 1/`=colsof(`b')' {
            local positions `positions' `j'
        }
    }
    local i = 0
    foreach j of local positions {
        local ++i
        file write `handle' "`model',coef,`i',0," %25.17g (`t'[1,`j']) _n
        file write `handle' "`model',se,`i',0," %25.17g (`t'[2,`j']) _n
        file write `handle' "`model',p_coef,`i',0," %25.17g (`t'[4,`j']) _n
        file write `handle' "`model',interval,`i',1," %25.17g (`t'[5,`j']) _n
        file write `handle' "`model',interval,`i',2," %25.17g (`t'[6,`j']) _n
        local k = 0
        foreach l of local positions {
            local ++k
            file write `handle' "`model',cov,`i',`k'," %25.17g (`v'[`j',`l']) _n
        }
    }
    file write `handle' "`model',n,0,0," %25.17g (e(N)) _n
    file write `handle' "`model',modelDf,0,0," %25.17g (e(df_m)) _n
    if inlist("`model'", "logit", "probit", "iv") {
        file write `handle' "`model',statistic,0,0," %25.17g (e(chi2)) _n
        file write `handle' "`model',p,0,0," %25.17g (chi2tail(e(df_m),e(chi2))) _n
        if "`model'" != "iv" file write `handle' "`model',r2,0,0," %25.17g (e(r2_p)) _n
    }
    else {
        file write `handle' "`model',df,0,0," %25.17g (e(df_r)) _n
        file write `handle' "`model',statistic,0,0," %25.17g (e(F)) _n
        file write `handle' "`model',p,0,0," %25.17g (Ftail(e(df_m),e(df_r),e(F))) _n
        file write `handle' "`model',r2,0,0," %25.17g (e(r2)) _n
        file write `handle' "`model',adjR2,0,0," %25.17g (e(r2_a)) _n
    }
end

regress y x z
export_result `out' ols
regress y x z, vce(robust)
export_result `out' robust
regress y x z, vce(cluster id)
export_result `out' cluster
regress y x z [aweight=weight]
export_result `out' analytic
regress y x z [fweight=freq]
export_result `out' frequency
generate byte post = year >= 2003
regress y i.group##i.post x
export_result `out' did
logit binary x z
export_result `out' logit
probit binary x z
export_result `out' probit
ivregress 2sls y (x = z)
export_result `out' iv
file close `out'

xtset id year
generate double lag = L.x
generate double lead = F.x
generate double change = D.x
rename year t
keep id t lag lead change
export delimited using "`fixture'/actual-stata-data.csv", replace
