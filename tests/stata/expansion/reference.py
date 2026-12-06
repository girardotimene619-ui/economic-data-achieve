"""Independent references for the browser acceptance suite (Python, NumPy, SciPy).
No input from the JavaScript engine or its browser logs is used here.
"""
from datetime import date
from pathlib import Path
import json

import numpy as np
import pandas as pd
from scipy import optimize, special, stats

FIXTURES = Path(__file__).with_name("fixtures")
REF = {}


def fixture(code):
    return pd.read_csv(FIXTURES / f"{code}.csv")


def specs(number, *checks):
    REF[f"T{number:03}"] = list(checks)


def result(path, value, source="actual", index=-1):
    return {"source": source, "index": index, "path": path, "expected": value}


def col(variable, values, source="probe"):
    return {"source": source, "path": "column:" + variable, "expected": list(values)}


def display(value):
    return result("numeric", None if value == "." else value)


def summary(path, value):
    return result("summary." + path, value)


def ols(y, X, mode="ols", weights=None, level=.95):
    n, k = X.shape
    w = np.ones(n) if weights is None else np.asarray(weights)
    A = X * np.sqrt(w[:, None])
    beta = np.linalg.lstsq(A, y * np.sqrt(w), rcond=None)[0]
    error = y - X @ beta
    rss = w @ (error**2)
    bread = np.linalg.inv(A.T @ A)
    df = n - k
    if mode == "ols":
        V = bread * rss / df
    else:
        hat = np.einsum("ij,jk,ik->i", A, bread, A)
        score = X * (w * error)[:, None]
        correction = n / df if mode == "robust" else (1 - hat) ** (-1 if mode == "hc2" else -2)
        V = bread @ (score.T @ (score * np.broadcast_to(correction, n)[:, None])) @ bread
    se = np.sqrt(V.diagonal())
    r2 = 1 - rss / (w @ (y - np.average(y, weights=w))**2)
    quantile = stats.t.ppf((1 + level) / 2, df)
    wald = beta[:-1] @ np.linalg.solve(V[:-1, :-1], beta[:-1]) / (k - 1)
    return dict(n=n, df=df, modelDf=k-1, coefficients=beta, covariance=V,
                standardErrors=se, r2=r2, adjR2=1 - (1-r2)*(n-1)/df,
                rmse=np.sqrt(rss * n / w.sum() / df), statistic=wald, p=stats.f.sf(wald, k-1, df),
                pValues=2*stats.t.sf(np.abs(beta/se), df),
                intervals=np.stack((beta-quantile*se, beta+quantile*se), axis=1))


def model(number, values, names):
    specs(number, *[result("numeric." + key, val) for key, val in values.items()],
          result("numeric.names", names))


T, P, D, R, Q, M, U = [fixture(code) for code in "TPDRQMU"]
X = np.column_stack((R.x, R.z, np.ones(len(R))))
y = R.y.to_numpy()
x = T.set_index("t").x
specs(1, {"source": "actual", "path": "error", "expected": "delta"},
      result("lines", ["Not set"], "probe"), summary("observations", len(Q)))
specs(2, summary("observations", len(T)), result("lines", ["t · delta = 2"]))
shift = lambda t, step: x.get(t + step, np.nan)
for number, name, step in [(3, "gaplag", -2), (4, "gaplead", 2), (8, "l2gap", -4)]:
    specs(number, col(name, (shift(t, step) for t in T.t)))
for number, name, offset in [(5, "gapdiff", 2), (6, "seas", 4)]:
    specs(number, col(name, (shift(t, 0) - shift(t, -offset) for t in T.t)))
specs(7, col("ld", (shift(t, -2) - shift(t, -4) if t-2 in x.index else np.nan for t in T.t)))
specs(9, summary("observations", len(P)), result("lines", ["p · t · delta = 2"]))
specs(10, col("pgap", P.groupby("p")["x"].shift(2)))
epoch = date(1960, 1, 1)
for i, val in enumerate([(epoch-epoch).days, (date(2024, 2, 29)-epoch).days,
                         (date(1960, 3, 1)-epoch).days, ".", 12*(2024-1960)+11,
                         4*(2024-1960)+3, (date(1960, 2, 1)-epoch).days, 2, 1,
                         epoch.strftime("%d%b%Y").lower()], 11):
    specs(i, display(val))

specs(20, result("lines", [epoch.strftime("%d%b%Y").lower()]))

values = D.x.to_list()
values[3] = ".a"
specs(21, col("x", values.copy()))
values[4] = ".z"
specs(22, col("x", values.copy()))
for i, val in enumerate([D.x.isna().sum(), 2, 3, 3], 23):
    specs(i, result("returned.N", val))
specs(27, col("ext", [int(v == ".a") for v in values]))
specs(28, col("arith", [v + 1 if not isinstance(v, str) else None for v in values]))
sorted_index = [4, 3, 2, 5, 1, 0]
specs(29, col("id", D.id.iloc[sorted_index]), col("x", [values[i] for i in sorted_index]))
specs(30, {"source": "file", "path": "x", "expected": [values[i] for i in sorted_index]},
      {"source": "file", "path": "id", "expected": list(D.id.iloc[sorted_index])})
specs(31, col("id", D.id.iloc[sorted_index]), col("x", [values[i] for i in sorted_index]))
specs(32, col("shortname", D.s.str.slice(1, 4)))
specs(33, col("pos", D.s.str.find("a") + 1))
for i, val in enumerate(["abc", "a-b-b".replace("b", "c"), len("初音未来"), "初音未来"[1:3], -12.5,
                         f"{12.345:.2f}", len("初音".encode())], 34):
    specs(i, display(val))
specs(41, result("headers", ["id", "x"], "probe"), col("id", M.id), col("x", M.x))
specs(42, result("headers", list(M.columns), "probe"), col("id", M.id[M.id >= 3]), col("x", M.x[M.id >= 3]))
specs(43, result("headers", list(M.columns), "probe"), col("id", M.id[M.id >= 3]))
joined = M.merge(U, how="outer", on="id", suffixes=("_m", "_u"), indicator=True)
both = joined._merge == "both"
update = both & joined.x_m.isna() & joined.x_u.notna()
conflict = both & joined.x_m.notna() & joined.x_u.notna() & (joined.x_m != joined.x_u)
codes = np.select([update, conflict, joined._merge == "left_only", joined._merge == "right_only"], [4, 5, 1, 2], default=3)
filled = joined.x_m.combine_first(joined.x_u)
specs(44, col("id", joined.id), col("x", filled), col("_merge", codes))
specs(45, col("id", joined.id), col("x", filled.where(~conflict, joined.x_u)), col("_merge", codes))
specs(46, {"source": "actual", "path": "error", "expected": "断言失败"},
      col("id", joined.id), col("_merge", joined._merge.map({"both": 3, "left_only": 1, "right_only": 2})))
specs(47, col("id", joined.id[update | conflict]), col("x", filled[update | conflict]),
      col("_merge", codes[update | conflict]))
appended = pd.concat([fixture(code).assign(src=i) for i, code in enumerate("MAB")], ignore_index=True)
specs(48, col("id", appended.id), col("src", appended.src), col("g", appended.g), col("z", appended.z))
specs(49, col("id", appended.id), col("src", appended.src), col("g", appended.g.where(appended.src == 0)),
      result("headers", ["id", "x", "g", "src"], "probe"))
specs(50, {**result("lines", "新一轮验证", "probe"), "contains": True})
specs(51, result("rows", [[1, "甲"], [2, "乙"]], "probe", 0))
specs(52, result("rows", [[1, "甲"], [2, "二组"]], "probe", 0),
      result("rows", [[1, "甲"], [2, "乙"]], "probe", 1))
specs(53, col("g", D.g), result("summary.variables.g.valueLabel", "groupcopy"))
specs(54, col("gnew", D.g * 10), col("g", D.g), result("summary.variables.gnew.labels", {"10": "low", "20": "high"}))
specs(55, result("headers", ["g", "gnew", "id", "s", "x"], "probe"))
metadata_columns = ["g", "gnew", "key", "s", "val"]
specs(56, result("headers", metadata_columns, "probe"), col("key", D.id), col("val", D.x))
specs(57, *({"source": "file", "path": path, "expected": expected} for path, expected in [
    ("columns", metadata_columns), ("label", "新一轮验证"), ("val", D.x.to_list()),
    ("labels.g", {"1":"甲", "2":"二组"}), ("labels.gnew", {"10":"low", "20":"high"})]))
specs(58, result("headers", metadata_columns, "probe"), col("val", D.x),
      result("summary.variables.g.labels", {"1": "甲", "2": "二组"}),
      result("summary.variables.gnew.labels", {"10": "low", "20": "high"}))
specs(59, col("med", D.groupby("g").x.transform("median")))
specs(60, col("tag", (~D.duplicated(["g", "x"]) & D.x.notna()).astype(int)))
a, b = Q[["x", "y"]].to_numpy().T
for i, val in enumerate([a.mean(), b.mean(), a.std(ddof=1), b.std(ddof=1), len(a), len(b)], 61):
    specs(i, display(val))
tt = stats.ttest_rel(a, b)
d = a-b
paired_returns = dict(mu_1=a.mean(), mu_2=b.mean(), sd_1=a.std(ddof=1), sd_2=b.std(ddof=1), N_1=len(a), N_2=len(b),
                      mu_diff=d.mean(), sd_diff=d.std(ddof=1), t=tt.statistic, p=tt.pvalue, df_t=len(a)-1, level=95)
for key, arr in [("1", a), ("2", b), ("diff", d)]:
    interval = stats.t.interval(.95, len(arr)-1, loc=arr.mean(), scale=stats.sem(arr))
    paired_returns.update({"lb_"+key: interval[0], "ub_"+key: interval[1]})
paired_returns.update(se=stats.sem(d), se_1=stats.sem(a), se_2=stats.sem(b),
                      p_l=stats.t.cdf(tt.statistic, len(d)-1), p_u=stats.t.sf(tt.statistic, len(d)-1))
specs(67, result("numeric", paired_returns))
groups = [R.y[R.g == i].to_numpy() for i in sorted(R.g.unique())]
F = stats.f_oneway(*groups)
bart = stats.bartlett(*groups)
specs(68, result("rows", [[i, g.mean(), g.std(ddof=1), len(g)] for i,g in enumerate(groups)] +
                             [["Total", R.y.mean(), R.y.std(ddof=1), len(R)]], index=0),
      result("numeric", dict(N=len(R), F=F.statistic, p=F.pvalue, chi2bart=bart.statistic, pBartlett=bart.pvalue)))
comparisons = []
for i in range(len(groups)):
    for j in range(i):
        mse = sum((len(g)-1)*g.var(ddof=1) for g in groups)/(len(R)-len(groups))
        diff = groups[i].mean()-groups[j].mean()
        se = np.sqrt(mse*(1/len(groups[i])+1/len(groups[j])))
        comparisons.append([i,j,diff,se,min(1, 6*stats.t.sf(abs(diff/se), len(R)-len(groups)))])
specs(69, result("rows", comparisons))
specs(70, result("numeric", dict(n=len(R), p1=R.b.mean(), z=0, p=1)))
split = [R.b[R.g != 2], R.b[R.g == 2]]
specs(71, result("numeric", dict(n=len(split[0]), n2=len(split[1]), p1=split[0].mean(), p2=split[1].mean(), z=0, p=1)))
for i, names in [(72, ["x","y"]), (73, ["y","z"])]:
    test = stats.spearmanr(R[names[0]], R[names[1]])
    specs(i, result("numeric", dict(N=len(R), rho=test.statistic, p=test.pvalue)))
kendall = stats.kendalltau(R.y, R.x, method="asymptotic")
i,j = np.triu_indices(len(R),1)
score = np.sum(np.sign(R.y.to_numpy()[i]-R.y.to_numpy()[j])*np.sign(R.x.to_numpy()[i]-R.x.to_numpy()[j]))
raw_z = stats.norm.isf(kendall.pvalue/2)
se_score = abs(score)/raw_z
specs(74, result("numeric", dict(N=len(R), tau_b=kendall.statistic,
      tau_a=2*score/(len(R)*(len(R)-1)), score=score, se_score=se_score, p=2*stats.norm.sf((abs(score)-1)/se_score))))
count = pd.crosstab(R.g, R.b).to_numpy()
freq = np.column_stack((count, count.sum(1)))
specs(75, result("rows", [[i, *r] for i,r in enumerate(freq)] + [["Total", *freq.sum(0)]], index=0),
      result("rows", [[i, *r] for i,r in enumerate(np.column_stack((100*count/count.sum(0), 100*count.sum(1)/count.sum())))] +
             [["Total", 100, 100, 100]], index=1),
      result("rows", [[i, *r] for i,r in enumerate(100*freq/count.sum())] + [["Total", *(100*freq.sum(0)/count.sum())]], index=2),
      result("rows", [[0, 2, 1]]))
exact = pd.crosstab(R.g == 2, R.b).to_numpy()
specs(76, result("rows", [[i, *r, sum(r)] for i,r in enumerate(exact)] + [["Total", *exact.sum(0), exact.sum()]], index=0),
      result("numeric.two", stats.fisher_exact(exact).pvalue), result("numeric.one", stats.fisher_exact(exact, alternative="less").pvalue))
cov = R[["x","y"]].cov().to_numpy()
specs(77, result("matrices.C", cov), result("returned.N", len(R)))
for i, adjustment in enumerate([lambda p: min(1, 3*p), lambda p: -np.expm1(3*np.log1p(-p))], 78):
    cols = ["x","y","z"]
    tests = [[stats.pearsonr(R[left], R[right]) for right in cols[:j+1]] for j,left in enumerate(cols)]
    specs(i, result("rows", [[name, *[p.statistic for p in line]] for name,line in zip(cols,tests)], index=0),
          result("rows", [[name, *[adjustment(p.pvalue) for p in line[:-1]], ""] for name,line in zip(cols,tests)]))
rank = stats.rankdata(abs(d))
z = (sum(rank[d>0]) - sum(rank)/2) / np.sqrt(sum(rank**2)/4)
specs(80, result("numeric", dict(N=len(d), positive=len(d), negative=0, zero=0,
                                 positiveRank=sum(rank), negativeRank=0, z=z, p=2*stats.norm.sf(z), p_exact=stats.wilcoxon(d, method="exact").pvalue)))
for i, mode in enumerate(["hc2", "hc3", "robust", "ols"], 81):
    model(i, ols(y, X, mode, R.pw if i == 83 else None, .90 if i == 84 else .95), ["x","z","_cons"])
base = ols(y, X)
coef, V = base["coefficients"], base["covariance"]
specs(85, result("rows", [coef], "probe"), result("numeric.columnNames", ["x","z","_cons"], "probe"))
specs(86, result("rows", V, "probe"), result("numeric.rowNames", ["x","z","_cons"], "probe"),
      result("numeric.columnNames", ["x","z","_cons"], "probe"))
specs(87, display(V[0,0]))
specs(88, display(coef[-1]))
specs(89, result("rows", np.outer(coef, coef), "probe"))
delta = coef[:2]-[1,.5]
f = delta @ np.linalg.solve(V[:2,:2], delta)/2
specs(90, result("returned", dict(F=f, df=2, df_r=15, p=stats.f.sf(f,2,15))))
factor = ols(y, np.column_stack((R.x,R.z,R.g==0,R.g==2,np.ones(len(R)))))
model(91, factor, ["x","z","0.g","2.g","_cons"])
beta, VC = factor["coefficients"][2:4], factor["covariance"][2:4,2:4]
f = beta @ np.linalg.solve(VC,beta)/2
specs(92, result("returned", dict(F=f,df=2,df_r=13,p=stats.f.sf(f,2,13))))
model(93, base, ["x","z","_cons"])
REF["T093"].append(result("numeric.omitted", ["xdup"]))
specs(94, result("rows", [np.insert(coef, 2, 0)], "probe"))
specs(95, result("rows", np.insert(np.insert(V, 2, 0, axis=0), 2, 0, axis=1), "probe"))
training = np.arange(len(y)) < 12
fit = X @ ols(y[training], X[training])["coefficients"]
specs(96, col("outside", np.where(~training, fit, np.nan)))
specs(97, col("id", R.id.iloc[::-1]))
specs(98, col("used", training.astype(int)[::-1]))
specs(99, col("sortedfit", fit[::-1]))
specs(100, col("inres", np.where(training, y-fit, np.nan)[::-1]))


def asymptotic(beta, cov, n, ll=None, null_ll=None, level=.95, df=None, clusters=None):
    k = len(beta)
    se = np.sqrt(cov.diagonal())
    wald = beta[:-1] @ np.linalg.solve(cov[:-1,:-1], beta[:-1])
    if null_ll is not None:
        wald = 2*(ll-null_ll)
    statistic = wald if df is None else wald/(k-1)
    distribution = stats.norm if df is None else stats.t(df)
    half_width = se * distribution.ppf((1+level)/2)
    return dict(n=n, coefficients=beta, covariance=cov, standardErrors=se, modelDf=k-1,
        statistic=statistic, p=stats.chi2.sf(statistic,k-1) if df is None else stats.f.sf(statistic,k-1,df),
        pValues=2*distribution.sf(abs(beta/se)), intervals=np.column_stack((beta-half_width,beta+half_width)),
        **({} if ll is None else {"ll":ll}), **({} if df is None else {"df":df}),
        **({} if clusters is None else {"clusters":clusters}))


def scores_v(bread, scores, mode, group=None, correction=None):
    if group is not None:
        scores = np.array([scores[np.asarray(group)==key].sum(0) for key in np.unique(group)])
    n = len(scores)
    return bread @ (scores.T @ scores) @ bread * (n/(n-1) if correction is None else correction)


def binary(method, mode="oim", weights=None, level=.95):
    observed = R.b.to_numpy()
    w = np.ones(len(R)) if weights is None else np.asarray(weights)
    n = int(w.sum())
    def pieces(beta):
        eta = X @ beta
        signed = np.where(observed, eta, -eta)
        sign = 2*observed-1
        if method=="logit":
            prob = special.expit(eta)
            return (observed-prob), prob*(1-prob), special.log_expit(signed)
        logp = special.log_ndtr(signed)
        ratio = np.exp(stats.norm.logpdf(signed)-logp)
        return sign*ratio, ratio*(ratio+signed), logp
    def equations(beta):
        score, weight, _ = pieces(beta)
        return X.T @ (w*score), -(X.T @ (X*(w*weight)[:,None]))
    outcome = optimize.root(equations,np.zeros(3),jac=True,tol=1e-11)
    assert np.max(np.abs(equations(outcome.x)[0])) < 1e-10
    score, _, logp = pieces(outcome.x)
    bread = np.linalg.inv(-equations(outcome.x)[1])
    pooled = np.average(observed,weights=w)
    ll = w @ logp
    ll0 = n*(pooled*np.log(pooled)+(1-pooled)*np.log1p(-pooled))
    clusters = None
    if mode == "oim":
        cov = bread
    else:
        group = R.cl if mode=="cluster" else None
        clusters = None if group is None else group.nunique()
        cov = scores_v(bread, X*(w*score)[:,None], mode, group)
    reference = asymptotic(outcome.x,cov,n,ll,ll0 if mode=="oim" else None,level,clusters=clusters)
    reference.update(ll0=ll0,r2=1-ll/ll0)
    return reference


order = ["x","z","_cons"]
for number, method, mode, weights in [(101,"logit","robust",None),(102,"logit","cluster",None),(103,"probit","robust",None),
                                      (104,"probit","cluster",None),(105,"logit","oim",R.fw),(106,"probit","oim",R.fw)]:
    model(number, binary(method,mode,weights), order)
for number, level in [(107,.95),(108,.90)]:
    ref = binary("logit",level=level)
    model(number,ref,order)
    beta,se,limits = ref["coefficients"], ref["standardErrors"], ref["intervals"]
    REF[f"T{number}"].append(result("rows", [[name, np.exp(b), np.exp(b)*s, b/s, p, *np.exp(l)]
          for name,b,s,p,l in zip(order,beta,se,ref["pValues"],limits)]))
binary_logit = binary("logit")
log_eta = X @ binary_logit["coefficients"]
log_pr = special.expit(log_eta)
specs(109,col("oddspr",log_pr))
specs(110,col("logodds",log_eta))
for number, threshold in [(111,.5),(112,.6)]:
    actual, predicted = R.b == 1, log_pr >= threshold
    tp,fp,fn,tn = (int(np.sum(a)) for a in [actual&predicted,~actual&predicted,actual&~predicted,~actual&~predicted])
    specs(number,result("numeric",dict(cutoff=threshold,n=len(R),cells=[[tp,fp],[fn,tn]],correctlyClassified=100*(tp+tn)/len(R))))
probit = binary("probit")
eta_probit = X @ probit["coefficients"]
specs(113,col("prhat",stats.norm.cdf(eta_probit)))
specs(114,col("xbhat",eta_probit))


def margin(number, beta, vcov, specs_, df=None):
    estimates, variances, gradients = [], [], []
    for function in specs_:
        estimate = function(beta)
        # Independent symmetric differentiation, including nonlinear probability derivatives.
        h = 2e-5
        gradient = np.array([(function(beta+step*h)-function(beta-step*h))/(2*h) for step in np.eye(len(beta))])
        gradients.append(gradient)
        estimates.append(estimate)
        variances.append(gradient @ vcov @ gradient)
    distribution = stats.norm if df is None else stats.t(df)
    crit = distribution.ppf(.975)
    rows = []
    for value,var in zip(estimates,variances):
        se = np.sqrt(max(0,var))
        if se == 0:
            rows.append(dict(estimate=value,se=0))
        else:
            rows.append(dict(estimate=value,se=se,lower=value-crit*se,upper=value+crit*se,stat=value/se,p=2*distribution.sf(abs(value)/se)))
    specs(number,result("numeric",rows))
    return np.asarray(gradients) @ vcov @ np.asarray(gradients).T


prb,pvc=probit["coefficients"],probit["covariance"]
Xbar=X.mean(0,keepdims=True)
for number, design in [(115,X),(116,Xbar)]:
    margin(number,prb,pvc,[lambda beta,i=i,design=design: np.mean(stats.norm.pdf(design@beta)*beta[i]) for i in [0,1]])
design_p = lambda x: np.column_stack((np.full(len(R), x),R.z,np.ones(len(R))))
margin(117,prb,pvc,[lambda b,x=x: np.mean(stats.norm.cdf(design_p(x)@b)) for x in range(-1,3)])
margin(118,prb,pvc,[lambda b,g=g: np.mean(stats.norm.cdf(X[R.g==g]@b)) for g in range(3)])
margin(119,prb,pvc,[lambda b: np.mean(stats.norm.cdf(Xbar@b))])
margin(120,prb,pvc,[lambda b: np.mean(X@b)])


def interaction_design(x=R.x, g=R.g):
    x,g=np.broadcast_arrays(x,g,R.z)[:2]
    return np.column_stack((x,g==1,g==2,x*(g==1),x*(g==2),R.z,np.ones(len(R))))


inter = ols(y,interaction_design())
ib,iv=inter["coefficients"],inter["covariance"]
pm = lambda b,x=R.x,g=R.g,mask=np.ones(len(R),dtype=bool): (interaction_design(x,g)[mask]@b).mean()
dx = lambda b,g=R.g: np.mean(b[0] + b[3]*(np.asarray(g)==1) + b[4]*(np.asarray(g)==2))
def im(number, ref):
    return margin(number,ib,iv,ref,inter["df"])
im(121,[lambda b,g=g:pm(b,g=g) for g in range(3)])
im(122,[lambda b,g=g:pm(b,g=g)-pm(b,g=0) for g in [1,2]])
im(123,[lambda b,g=g:dx(b,g) for g in range(3)])
im(124,[dx])
im(125,[lambda b,x=x,g=g:pm(b,x,g) for x in [0,2] for g in range(3)])
im(126,[lambda b,g=g:dx(b,g) for g in range(3)])
im(127,[dx,lambda b:b[5]])
im(128,[lambda b,x=x,g=g:pm(b,x,g) for x in [0,1] for g in range(3)])
im(129,[lambda b,g=g:pm(b,mask=R.g==g) for g in range(3)])
im(130,[lambda b,high=high,low=low:pm(b,g=high)-pm(b,g=low) for high in range(1,3) for low in range(high)])
im(131,[lambda b,x=x:pm(b,x) for x in range(4)])
im(132,[lambda b,g=g:pm(b,g=g,mask=R.x>=0) for g in range(3)])
im(133,[lambda b,g=g:dx(b,R.g[R.g==g]) for g in range(3)])
im(134,[lambda b,g=g:pm(b,g=g) for g in [0,2]])
post_v=im(135,[lambda b,g=g:pm(b,g=g) for g in range(3)])
specs(136,result("rows", post_v,"probe"),result("numeric.columnNames",["0.g","1.g","2.g"],"probe"))
quad = ols(y,np.column_stack((R.x,R.x**2,R.z,np.ones(len(R)))))
qb,qv=quad["coefficients"],quad["covariance"]
margin(137,qb,qv,[lambda b,x=x:b[0]+2*x*b[1] for x in [-1,0,1,2]],quad["df"])
margin(138,qb,qv,[lambda b,x=x:x*b[0]+x*x*b[1]+R.z.mean()*b[2]+b[3] for x in [-2,0,2]],quad["df"])
margin(140,qb,qv,[lambda b:b[0]+2*R.x[R.x>=0].mean()*b[1]],quad["df"])


Vdata = fixture("V")
def regressors(df, columns):
    return np.column_stack([*[np.asarray(df[col]) for col in columns],np.ones(len(df))])


def iv_fit(frame, mode="plain", small=False):
    obs = frame.y.to_numpy()
    D=regressors(frame,["d","c"])
    Z=regressors(frame,["c","z1","z2"])
    n,k=D.shape
    H=Z@np.linalg.lstsq(Z,D,rcond=None)[0]
    beta=np.linalg.lstsq(H,obs,rcond=None)[0]
    residual=obs-D@beta
    bread=np.linalg.inv(H.T@H)
    clusters=None
    df=n-k if small else None
    if mode=="plain":
        cov=bread*(residual@residual)/(n-k if small else n)
    elif mode=="robust":
        cov=scores_v(bread,H*residual[:,None],mode,correction=n/(n-k) if small else 1)
    else:
        clusters=frame.cl.nunique()
        cov=scores_v(bread,H*residual[:,None],mode,frame.cl,correction=(n/(n-k)*clusters/(clusters-1) if small else 1))
        df=clusters-1 if small else None
    ref=asymptotic(beta,cov,n,df=df,clusters=clusters)
    ref["rmse"]=np.sqrt((residual@residual)/(n-k if small else n))
    return ref,D,Z,residual


ivref,ivD,ivZ,iverrors=iv_fit(Vdata)
model(141,ivref,["d","c","_cons"])
def first_stage(number,frame,mode="ols",all_=False,diagnostic=True):
    response=frame.d.to_numpy()
    Z=regressors(frame,["c","z1","z2"])
    controls=regressors(frame,["c"])
    ref=ols(response,Z,mode if mode!="cluster" else "ols")
    restricted=response-controls@np.linalg.lstsq(controls,response,rcond=None)[0]
    partial=1-(ref["rmse"]**2*ref["df"])/(restricted@restricted)
    df=ref["df"]
    if mode=="cluster":
        bread=np.linalg.inv(Z.T@Z)
        errors=response-Z@ref["coefficients"]
        g=frame.cl.nunique()
        cov=scores_v(bread,Z*errors[:,None],mode,frame.cl,g/(g-1)*(len(frame)-1)/df)
        df=g-1
    else:
        cov=ref["covariance"]
    exclude=[1,2]
    beta=ref["coefficients"][exclude]
    test=beta@np.linalg.solve(cov[np.ix_(exclude,exclude)],beta)/2
    expected=dict(single=[[ref["r2"],ref["adjR2"],partial,test,2,df,stats.f.sf(test,2,df)]],
                  coefficients=ref["coefficients"][:,None],instrumentNames=["c","z1","z2","_cons"])
    if all_:
        expected["multi"]=[[partial,1-(1-partial)*(len(frame)-1)/(len(frame)-Z.shape[1]+1)]]
    if diagnostic:
        expected["mineig"]=(restricted@restricted-ref["rmse"]**2*ref["df"])/2/ref["rmse"]**2
    specs(number,result("numeric",expected))

first_stage(142,Vdata)
first_stage(143,Vdata,all_=True)
specs(144,col("ivres",iverrors))
specs(145,col("ivfit",ivD@ivref["coefficients"]))
predicted=ivZ@np.linalg.lstsq(ivZ,iverrors,rcond=None)[0]
sargan=len(Vdata)*(predicted@predicted)/(iverrors@iverrors)
basmann=sargan*(len(Vdata)-ivZ.shape[1])/(len(Vdata)-sargan)
specs(146,result("numeric",dict(sargan=sargan,p_sargan=stats.chi2.sf(sargan,1),basmann=basmann,p_basmann=stats.chi2.sf(basmann,1),df=1)))
ols_error=Vdata.y.to_numpy()-ivD@np.linalg.lstsq(ivD,Vdata.y,rcond=None)[0]
aug=np.column_stack((ivZ,Vdata.d))
pro=aug@np.linalg.lstsq(aug,ols_error,rcond=None)[0]
diff=pro@pro-predicted@predicted
durbin=len(Vdata)*diff/(ols_error@ols_error)
wu=diff/((ols_error@ols_error-diff)/(len(Vdata)-4))
specs(147,result("numeric",dict(durbin=durbin,p_durbin=stats.chi2.sf(durbin,1),wu=wu,p_wu=stats.f.sf(wu,1,len(Vdata)-4),df=1,wudf_r=len(Vdata)-4)))
specs(148,result("rows",[ivref["coefficients"]],"probe"),result("numeric.columnNames",["d","c","_cons"],"probe"))
specs(149,result("rows",ivref["covariance"],"probe"),result("numeric.rowNames",["d","c","_cons"],"probe"))
for number,mode,small in [(150,"plain",True),(151,"robust",True),(152,"robust",False),(155,"cluster",False),(157,"cluster",True)]:
    model(number,iv_fit(Vdata,mode,small)[0],["d","c","_cons"])
first_stage(153,Vdata,"robust",diagnostic=False)
first_stage(154,Vdata,"robust")
first_stage(156,Vdata,"cluster",diagnostic=False)
specs(158,{"source":"actual","path":"error","expected":"恰好识别"})
first_stage(159,Vdata.iloc[1:])
specs(160,col("rs",[None,*iv_fit(Vdata.iloc[1:])[3]]))


def panel_fit(frame, mode="re", group=None):
    y=frame.y.to_numpy()
    X=regressors(frame,["x","z"])
    n,k=X.shape
    memberships=frame.p.to_numpy()
    keys=np.unique(memberships)
    counts=np.array([np.sum(memberships==key) for key in keys])
    g=len(keys)
    loc=np.searchsorted(keys,memberships)
    mX=np.array([X[memberships==key].mean(0) for key in keys])
    my=np.array([y[memberships==key].mean() for key in keys])
    aX=X-mX[loc]+X.mean(0)
    ay=y-my[loc]+y.mean()
    fe=ols(ay,aX)
    fe_error=ay-aX@fe["coefficients"]
    sigmae=fe_error@fe_error/(n-g-k+1)
    be=ols(my,mX)
    sigu=max(0,be["rmse"]**2-sigmae*np.mean(1/counts))
    theta=1-np.sqrt(sigmae/(counts*sigu+sigmae))
    tX=X-theta[loc,None]*mX[loc]
    ty=y-theta[loc]*my[loc]
    if mode=="be":
        return {"coefficients":be["coefficients"],"covariance":be["covariance"],"standardErrors":be["standardErrors"],"n":n,"df":g-k}
    if mode=="fe":
        return dict(beta=fe["coefficients"],xb=X@fe["coefficients"],u=(my-mX@fe["coefficients"])[loc],
                    sigmae=sigmae,fe_error=fe_error,aX=aX)
    beta=np.linalg.lstsq(tX,ty,rcond=None)[0]
    err=ty-tX@beta
    bread=np.linalg.inv(tX.T@tX)
    if group is None:
        cov=bread*(err@err)/(n-k)
        clusters=None
    else:
        group_values=frame[group]
        clusters=group_values.nunique()
        correction=clusters/(clusters-1)*(n-1)/(n-k)
        cov=scores_v(bread,tX*err[:,None],mode,group_values,correction)
    ref=asymptotic(beta,cov,n,clusters=clusters)
    ref["panel"]=dict(groups=g,sigmaE=np.sqrt(sigmae),sigmaU=np.sqrt(sigu),rho=sigu/(sigu+sigmae))
    xb=X@beta
    u=(my-mX@beta)[loc]*(counts*sigu/(counts*sigu+sigmae))[loc]
    return ref,xb,u

for number, group in [(161,"p"),(162,"p"),(163,"region"),(165,None)]:
    model(number,panel_fit(P,group=group)[0],order)
specs(164,{"source":"actual","path":"error","expected":"同一聚类"},result("numeric",len(P),"probe",0),result("numeric","region","probe",1))
pr,p_xb,p_u=panel_fit(P)
for number,name,ref in [(166,"comb",P.y-p_xb),(167,"rand",p_u),(168,"part",P.y-p_xb-p_u),(169,"full",p_xb+p_u)]:
    specs(number,col(name,ref))
for number,name in [(170,"sigmaU"),(171,"sigmaE"),(172,"rho")]:
    specs(number,display(pr["panel"][name]))
pfe=panel_fit(P,"fe")
for number,name,ref in [(173,"fixe",pfe["u"]),(174,"fehat",pfe["xb"]+pfe["u"]),
                         (175,"femiss",P.y-pfe["xb"]-pfe["u"]),(176,"fecomb",P.y-pfe["xb"])]:
    specs(number,col(name,ref))
model(177,panel_fit(P,"be"),order)
nb, kb=len(P),3
bread=np.linalg.inv(pfe["aX"].T@pfe["aX"])
g=P.region.nunique()
acov=scores_v(bread,pfe["aX"]*pfe["fe_error"][:,None],"cluster",P.region,g/(g-1)*(nb-1)/(nb-P.p.nunique()-kb+1))
model(178,asymptotic(pfe["beta"],acov,nb,df=g-1,clusters=g),order)
for number,group in [(179,"p"),(180,"region")]:
    model(number,panel_fit(P[~((P.p==1)&(P.t==4))],group=group)[0],order)


for number,value in [(203,4),(205,"id g x"),(206,"green"),(208,20),(212,11),(213,7),(218,D.x.mean())]:
    specs(number,display(value))
specs(201,result("returned.numlist"," ".join(map(str,range(2,9,2)))),summary("observations",len(D)))
specs(202,result("numeric","4","probe"))
specs(204,result("numeric","id g x","probe"))
specs(207,result("numeric",sum(range(2,9,2)),"probe"))
K=np.array([[4,1],[1,3]])
specs(209,result("rows",K,"probe"))
specs(210,result("rows",np.linalg.inv(K),"probe"))
specs(211,result("rows",2*np.linalg.inv(K),"probe"))
specs(214,result("rows",K,"probe"),result("numeric.columnNames",["aa","bb"],"probe"))
specs(215,result("rows",K,"probe"),result("numeric.rowNames",["aa","bb"],"probe"))
specs(216,result("title","Program defined"),result("lines",["round_avg"]))
specs(217,result("returned.avg",D.x.mean()))
specs(219,result("title","Program dropped"),{"source":"probe","path":"error","expected":"不支持命令"})
specs(220,display(4+7))

def response_ref(family, exposure=None, mode="oim", glm=False):
    outcome = R.n.to_numpy() if family == "poisson" else R.b.to_numpy() if family == "binomial" else y
    off = np.zeros(len(R)) if exposure is None else np.log(np.asarray(exposure))
    clusters=None
    if family == "gaussian":
        raw = ols(outcome,X)
        beta, cov = raw["coefficients"], raw["covariance"]
        mu = X @ beta
        error=outcome-mu
        dev = error@error
        chi = dev
        scale = chi/(len(R)-X.shape[1])
        ll = np.sum(stats.norm.logpdf(outcome,mu,np.sqrt(chi/len(R))))
    elif family == "binomial":
        raw = binary("logit")
        beta,cov,ll=raw["coefficients"],raw["covariance"],raw["ll"]
        mu=special.expit(X@beta)
        dev=-2*ll
        chi=np.sum((outcome-mu)**2/(mu*(1-mu)))
        scale=1
    else:
        def fn(beta):
            mu=np.exp(X@beta+off)
            return X.T@(outcome-mu), -(X.T@(mu[:,None]*X))
        fit=optimize.root(fn,np.zeros(3),jac=True,tol=1e-11)
        assert np.max(np.abs(fn(fit.x)[0])) < 1e-9
        beta=fit.x
        mu=np.exp(X@beta+off)
        bread=np.linalg.inv(-fn(beta)[1])
        error=outcome-mu
        dev=2*np.sum(special.xlogy(outcome,outcome/mu)-error)
        chi=np.sum(error**2/mu)
        scale=1
        ll=np.sum(stats.poisson.logpmf(outcome,mu))
        if mode=="oim":
            cov=bread
        else:
            group=R.cl if mode=="cluster" else None
            clusters=None if group is None else group.nunique()
            cov=scores_v(bread,X*error[:,None],mode,group)
    null_ll=None
    if not glm and mode=="oim":
        offset_weight=np.exp(off)
        null_ll=np.sum(stats.poisson.logpmf(outcome,offset_weight*outcome.sum()/offset_weight.sum()))
    ref=asymptotic(beta,cov,len(R),ll,null_ll,clusters=clusters)
    if glm:
        ref.update(statistic=None,p=None)
    ref.update(scale=scale,deviance=dev,pearson=chi,dfResidual=len(R)-X.shape[1],family=family)
    return ref,mu

poisson,mu=response_ref("poisson")
model(181,poisson,order)
specs(182,col("mu",mu))
specs(183,col("lnmu",np.log(mu)))
df=poisson["dfResidual"]
dv,pr=poisson["deviance"],poisson["pearson"]
specs(184,result("numeric",dict(deviance=dv,pearson=pr,df=df,pDeviance=stats.chi2.sf(dv,df),pPearson=stats.chi2.sf(pr,df))))
model(185,poisson,order)
REF["T185"].append(result("rows",[[name,np.exp(b),np.exp(b)*s,b/s,p,*np.exp(l)] for name,b,s,p,l in
    zip(order,poisson["coefficients"],poisson["standardErrors"],poisson["pValues"],poisson["intervals"])]))
for number,mode in [(186,"robust"),(187,"cluster")]:
    model(number,response_ref("poisson",mode=mode)[0],order)
exposed,mu_exp=response_ref("poisson",exposure=R.expo)
model(188,exposed,order)
specs(189,col("mu_exp",mu_exp))
specs(190,col("rate_exp",mu_exp/R.expo))
model(191,exposed,order)
model(192,response_ref("gaussian",glm=True)[0],order)
model(193,response_ref("poisson",glm=True)[0],order)
specs(194,col("glm_mu",mu))
specs(195,col("glm_pearson",(R.n-mu)/np.sqrt(mu)))
specs(196,col("glm_dev",np.sign(R.n-mu)*np.sqrt(2*(special.xlogy(R.n,R.n/mu)-(R.n-mu)))))
model(197,response_ref("binomial",glm=True)[0],order)
specs(198,col("bmu",log_pr))
for number,mode in [(199,"robust"),(200,"cluster")]:
    model(number,response_ref("poisson",mode=mode,glm=True)[0],order)


S=fixture("S")
def adf_calc(column,lags,trend=False,constant=True):
    series=S[column]
    diff=series.diff()
    frame=pd.DataFrame({"y":diff,"lag":series.shift(),**{f"d{i}":diff.shift(i) for i in range(1,lags+1)}}).dropna()
    y=frame.pop("y").to_numpy()
    if trend:
        frame["trend"]=frame.index+1
    if constant:
        frame["intercept"]=1.
    X=frame.to_numpy()
    beta=np.linalg.lstsq(X,y,rcond=None)[0]
    error=y-X@beta
    cov=np.linalg.inv(X.T@X)*(error@error)/(len(y)-len(beta))
    z=beta[0]/np.sqrt(cov[0,0])
    return dict(N=len(y),lags=lags,Zt=z,covariance=cov,coefficients=beta)

def fuller_25_50(n, trend=False, constant=True):
    # Reference is independently interpolated with NumPy. The intervals
    # bracket the known Stata examples, with the values traced in the report.
    if trend:
        limits=np.array([[-4.38,-4.15],[-3.60,-3.50],[-3.24,-3.18]])
    elif constant:
        limits=np.array([[-3.75,-3.58],[-3.00,-2.93],[-2.63,-2.60]])
    else:
        limits=np.array([[-2.66,-2.62],[-1.95,-1.95],[-1.60,-1.61]])
    return {key:np.interp(n,[25,50],pair) for key,pair in zip(["cv_1","cv_5","cv_10"],limits)}

adf_tails = dict(zip([221,222,223,224],[1.03959811e-10,6.62379147e-10,4.39548308e-6,3.84391646e-5]))
for number,column,lags,trend,constant in [(221,"x",0,False,True),(222,"x",1,False,True),
    (223,"x",2,False,True),(224,"walk",1,True,True),(225,"walk",0,False,False)]:
    ref=adf_calc(column,lags,trend,constant)
    ref.update(fuller_25_50(ref["N"],trend,constant))
    specs(number,result("numeric",ref))
    if constant:
        REF[f"T{number}"].append({**result("numeric.p",adf_tails[number]),"rtol":2e-7,"atol":1e-18})
    else:
        REF[f"T{number}"].append({"source":"actual","path":"numeric.p","absent":True,"expected":None})
specs(226,result("numeric",{"N":len(S)-1,"lags":0,"Zt":adf_calc("walk",0,False,False)["Zt"], **fuller_25_50(len(S)-1,constant=False)}),
      {"source":"actual","path":"numeric.p","absent":True,"expected":None})

def var_fit(p,dfk=False):
    Y=S[["x","y"]].to_numpy()
    X=np.column_stack([*[Y[p-i:len(Y)-i] for i in range(1,p+1)],np.ones(len(Y)-p)])
    y=Y[p:]
    beta=np.linalg.lstsq(X,y,rcond=None)[0]
    errors=y-X@beta
    sigma=(errors.T@errors)/(len(y)-X.shape[1] if dfk else len(y))
    A=np.linalg.inv(X.T@X)
    return dict(beta=beta, sigma=sigma,n=len(Y)-p,covariance=np.kron(sigma,A),dfk=dfk), X@beta,errors,A

one,fitted,errors,_=var_fit(1)
specs(227,result("numeric",one))
specs(228,col("xfit",[None,*fitted[:,0]]))
specs(229,col("yfit",[None,*fitted[:,1]]))
specs(230,col("xerr",[None,*errors[:,0]]))
two,_,_,_=var_fit(2)
small,_,_,AA=var_fit(2,True)
specs(231,result("numeric",two))
specs(232,result("numeric",small))
companion=np.vstack((small["beta"][:-1].T,np.column_stack((np.eye(2),np.zeros((2,2))))))
moduli=np.sort(np.abs(np.linalg.eigvals(companion)))[::-1]
specs(233,result("numeric",dict(moduli=moduli,stable=bool(np.all(moduli<1)))))
granger=[]
for i,outcome in enumerate(["x","y"]):
    other=1-i
    indices=[other,other+2]
    delta=small["beta"][indices,i]
    wald=delta@np.linalg.solve(AA[np.ix_(indices,indices)]*small["sigma"][i,i],delta)
    for excluded in [["x","y"][other],"ALL"]:
        granger.append(dict(equation=outcome,excluded=excluded,chi2=wald,df=2,p=stats.chi2.sf(wald,2)))
specs(234,result("numeric",granger))


def resample_fit(indices):
    take=np.asarray(indices)-1
    return np.linalg.lstsq(X[take],y[take],rcond=None)[0]

def jack(number,columns,group=None):
    groups=np.arange(len(R)) if group is None else group.to_numpy()
    subsets=[np.flatnonzero(groups!=key)+1 for key in np.unique(groups)]
    trial=[resample_fit(part)[columns] for part in subsets]
    m=len(trial)
    C=np.atleast_2d(np.cov(np.asarray(trial).T))*(m-1)**2/m
    names=[order[i] for i in columns]
    specs(number,result("numeric",dict(n=len(R),reps=m,successful=m,failed=0,names=names,
        covariance=C,coefficients=coef[columns],standardErrors=np.sqrt(C.diagonal()),
        trials=[dict(observations=sub,coefficients=b) for sub,b in zip(subsets,trial)])))

jack(235,[0,1,2])
jack(236,[0])
jack(239,[0],R.cl)
for number,coeffindex in [(237,0),(238,0),(240,1)]:
    specs(number,{"source":"actual","path":"numeric","bootstrap":True,"index":-1,
        "expected":dict(n=len(R),reps=40,coefficients=[coef[coeffindex]],names=[order[coeffindex]]),"coeffindex":coeffindex})

# The input form for T140 places if after the comma. The manual places
# qualifiers before the comma. Verify both rejection and the canonical form.
REF["T140"][0]["source"]="probe"
REF["T140"].insert(0,{"source":"actual","path":"error","expected":"命令限定顺序"})
expected_plot=[]
for x,estimate in zip([-2,0,2],REF["T138"][0]["expected"]):
    expected_plot.append(dict(x=x,estimate=estimate["estimate"],lower=estimate["lower"],upper=estimate["upper"]))
specs(139,result("numeric",dict(field="x",points=expected_plot,level=95)),
      {"source":"record","path":"renderedPoints","expected":3})


def primitive(value):
    if isinstance(value, (np.ndarray, pd.Series)):
        return [primitive(v) for v in value]
    if isinstance(value, dict):
        return {k: primitive(v) for k, v in value.items()}
    if isinstance(value, (tuple, list)):
        return [primitive(v) for v in value]
    if isinstance(value, np.generic):
        return primitive(value.item())
    return None if isinstance(value, float) and not np.isfinite(value) else value


if __name__ == "__main__":
    print(json.dumps(primitive(REF), indent=2, ensure_ascii=False, allow_nan=False))
