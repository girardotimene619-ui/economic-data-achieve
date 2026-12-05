"""Independent numerical reference built with NumPy and SciPy, using the documented Stata formulas."""
import json
from pathlib import Path

import numpy as np
from scipy import optimize, special, stats

ROOT = Path(__file__).resolve().parent
data = np.genfromtxt(ROOT / "synthetic.csv", delimiter=",", names=True)
sample = data[np.isfinite(data["y"])]
y = sample["y"]
n = len(sample)
x = np.column_stack([sample["x"], sample["z"], np.ones(n)])
names = ["x", "z", "_cons"]


def reference(design, outcome, coefficients, covariance, names, *, r2=None, adj=None, df=None, statistic=None, n=None):
    p = len(coefficients)
    sd = np.sqrt(covariance.diagonal())
    stat = coefficients / sd
    distribution = stats.norm if df is None else stats.t(df)
    error = distribution.ppf(.975) * sd
    return dict(names=names, n=len(outcome) if n is None else n, df=df, modelDf=p-1,
                coefficients=coefficients.tolist(), covariance=covariance.tolist(), standardErrors=sd.tolist(),
                intervals=np.column_stack([coefficients-error, coefficients+error]).tolist(),
                pValues=(2*distribution.sf(np.abs(stat))).tolist(), r2=r2, adjR2=adj,
                statistic=statistic, p=None if statistic is None else (
                    stats.chi2.sf(statistic,p-1) if df is None else stats.f.sf(statistic,p-1,df)))


def linear(design, outcome, labels, method="ols", w=None, group=None):
    count, p = design.shape
    weighted = np.ones(count) if w is None else w
    total = count if method != "frequency" else int(weighted.sum())
    weighted = weighted / weighted.mean() if method == "analytic" else weighted
    raw = np.sqrt(weighted)[:, None] * design
    coefs = np.linalg.lstsq(raw, np.sqrt(weighted) * outcome, rcond=None)[0]
    residuals = outcome - design @ coefs
    sse = (weighted * residuals**2).sum()
    tss = (weighted * (outcome - np.average(outcome, weights=weighted))**2).sum()
    r2 = 1-sse/tss
    adj = 1-(sse/tss)*(total-1)/(total-p)
    bread = np.linalg.inv(raw.T @ raw)
    df = total-p
    if method == "robust":
        scores = residuals[:,None]*weighted[:,None]*design
        covariance = total/(total-p) * bread @ scores.T @ scores @ bread
    elif method == "cluster":
        groups = np.unique(group)
        scores = np.array([(residuals[group == g, None] * design[group == g]).sum(axis=0) for g in groups])
        df = len(groups)-1
        covariance = len(groups)/df*(total-1)/(total-p)*bread @ scores.T @ scores @ bread
    else:
        covariance = sse/df*bread
    f = coefs[:-1] @ np.linalg.solve(covariance[:-1,:-1],coefs[:-1])/(p-1)
    return reference(design,outcome,coefs,covariance,labels,r2=r2,adj=adj,df=df,statistic=f,n=total)


def binary_model(kind):
    design = np.column_stack([data["x"], data["z"], np.ones(len(data))])
    outcome = data["binary"]
    signs = 2*outcome-1
    probit = kind == "probit"
    def loss(beta):
        eta = signs*(design @ beta)
        return -special.log_ndtr(eta).sum() if probit else np.logaddexp(0,-eta).sum()
    def gradient(beta):
        eta = signs*(design @ beta)
        ratio = np.exp(stats.norm.logpdf(eta)-special.log_ndtr(eta)) if probit else special.expit(-eta)
        return -design.T @ (signs*ratio)
    def hessian(beta):
        eta = signs*(design @ beta)
        if probit:
            ratio = np.exp(stats.norm.logpdf(eta)-special.log_ndtr(eta))
            w = ratio*(ratio+eta)
        else:
            w = special.expit(eta)*special.expit(-eta)
        return design.T @ (w[:,None]*design)
    solution = optimize.root(gradient,np.zeros(3),jac=hessian,tol=1e-12)
    assert abs(gradient(solution.x)).max() < 1e-9
    pbar = outcome.mean()
    ll0 = (outcome*np.log(pbar)+(1-outcome)*np.log1p(-pbar)).sum()
    return reference(design,outcome,solution.x,np.linalg.inv(hessian(solution.x)),names,
                     r2=1+loss(solution.x)/ll0,statistic=2*(-loss(solution.x)-ll0))


def iv_model():
    design = np.column_stack([sample["x"], np.ones(n)])
    instruments = np.column_stack([sample["z"], np.ones(n)])
    predicted = instruments @ np.linalg.lstsq(instruments, design,rcond=None)[0]
    coefs = np.linalg.lstsq(predicted,y,rcond=None)[0]
    resid = y-design@coefs
    rss = resid @ resid
    tss = ((y-y.mean())**2).sum()
    cov = rss/n*np.linalg.inv(predicted.T@predicted)
    return reference(design,y,coefs,cov,["x","_cons"],r2=None if rss>tss else 1-rss/tss,statistic=coefs[0]**2/cov[0,0])


def interaction():
    treated = sample["group"]
    post = (sample["year"] >= 2003).astype(float)
    design = np.column_stack([treated,post,treated*post,sample["x"],np.ones(n)])
    return linear(design,y,["1.group","1.post","1.group#1.post","x","_cons"])


references = {
    "ols": linear(x,y,names),
    "robust": linear(x,y,names,"robust"),
    "cluster": linear(x,y,names,"cluster",group=sample["id"]),
    "analytic": linear(x,y,names,"analytic",w=sample["weight"]),
    "frequency": linear(x,y,names,"frequency",w=sample["freq"]),
    "did": interaction(),
    "logit": binary_model("logit"),
    "probit": binary_model("probit"),
    "iv": iv_model(),
}
(ROOT / "expected-numpy.json").write_text(json.dumps(references, indent=2, allow_nan=False) + "\n")
