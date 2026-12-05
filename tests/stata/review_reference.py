"""Independent references for the first compatibility review (NumPy/SciPy)."""
import json
from pathlib import Path

import numpy as np
from openpyxl import load_workbook
from scipy import stats
from scipy.optimize import linprog, minimize
from scipy.special import expit, log_ndtr

HERE = Path(__file__).parent
FIXTURES = HERE / "fixtures"
sheet = load_workbook(FIXTURES / "indonesia-bop-2015-2024.xlsx", read_only=True, data_only=True).active
source = list(sheet.values)
data = np.array(source[1:], dtype=float)
year, y, goods, services = data[:, [0, 1, 2, 5]].T
groups = 1 + (year - year[0]) // 2
x = np.column_stack((goods, services, np.ones(y.size)))
n, k = x.shape


def ols(xx, yy):
    q, r = np.linalg.qr(xx)
    b = np.linalg.solve(r, q.T @ yy)
    errors = yy - xx @ b
    inv_r = np.linalg.inv(r)
    return b, errors, inv_r @ inv_r.T


def hc(scores, bread, correction=1):
    return correction * bread @ (scores.T @ scores) @ bread


def clustered(scores, ids):
    return np.array([scores[ids == key].sum(0) for key in np.unique(ids)])


def regression(coeff, covariance, outcome, residuals, df):
    se = np.sqrt(np.diag(covariance))
    statistic = coeff / se
    critical = stats.norm.ppf(.975) if df is None else stats.t.ppf(.975, df)
    p = 2 * (stats.norm.sf(np.abs(statistic)) if df is None else stats.t.sf(np.abs(statistic), df))
    return {"b": coeff.tolist(), "V": covariance.tolist(), "se": se.tolist(), "df": df,
            "p": p.tolist(), "ci": np.column_stack([coeff - critical * se, coeff + critical * se]).tolist(),
            "r2": 1 - np.sum(residuals ** 2) / np.sum((outcome - outcome.mean()) ** 2)}


b, residuals, bread = ols(x, y)
fitted = x @ b
e2 = residuals ** 2
aux = np.column_stack((fitted, np.ones(n)))
aux_y = e2/e2.mean()
_, aux_errors, _ = ols(aux, aux_y)
aux_tss = ((aux_y - aux_y.mean()) ** 2).sum()
aux_explained = aux_tss - aux_errors @ aux_errors
aux_r2 = aux_explained/aux_tss
normal = aux_explained/2
iid = n*aux_r2
fstat = aux_r2/(1-aux_r2)*(n-2)
classic = bread * (residuals @ residuals)/(n-k)
scores = x * residuals[:, None]

lag = np.r_[np.nan, y[:-1]]
lead = np.r_[y[1:], np.nan]
differences = np.r_[np.nan, np.diff(y)]
diff2 = np.r_[np.nan, np.nan, np.diff(y, n=2)]
panel_lag = np.where(np.r_[False, groups[1:] == groups[:-1]], lag, np.nan)


def pairwise(left, right):
    valid = np.isfinite(left) & np.isfinite(right)
    result = stats.pearsonr(left[valid], right[valid])
    return [int(valid.sum()), result.statistic, result.pvalue]


def nan_list(values):
    return [None if np.isnan(value) else value for value in values]


def binary(method):
    # Work with scaled covariates for an independent optimizer and map back.
    scale = np.array([10, 1])
    design = np.column_stack((year-year[0], np.ones(n))) / scale
    outcome = (y >= 0).astype(int)
    sign = 2*outcome-1

    def objective(beta):
        z = sign*(design@beta)
        return -np.sum(-np.logaddexp(0, -z) if method == "logit" else log_ndtr(z))

    def score(beta):
        z = sign*(design@beta)
        ratio = expit(-z) if method == "logit" else np.exp(stats.norm.logpdf(z)-log_ndtr(z))
        return -design.T @ (sign*ratio)

    sol = minimize(objective, np.zeros(design.shape[1]), jac=score, method="BFGS", options={"gtol": 1e-11})
    assert np.max(np.abs(score(sol.x))) < 1e-7, sol
    ll = -objective(sol.x)
    a = outcome.mean()
    ll0 = np.sum(outcome*np.log(a)+(1-outcome)*np.log1p(-a))
    return {"ll": ll, "ll0": ll0, "lr": 2*(ll-ll0), "llCoefficients": (sol.x/scale).tolist()}


def iv_reference(xx, zz, yy, ids):
    xhat = zz@np.linalg.lstsq(zz, xx, rcond=None)[0]
    coeff, _, projected_bread = ols(xhat, yy)
    errors = yy-xx@coeff
    scores = xhat*errors[:, None]
    return {
        "robust": regression(coeff, hc(scores, projected_bread), yy, errors, None),
        "cluster": regression(coeff, hc(clustered(scores, ids), projected_bread), yy, errors, None),
        "small": regression(coeff, hc(scores, projected_bread, len(yy)/(len(yy)-xx.shape[1])), yy, errors, len(yy)-xx.shape[1]),
    }


def panel_reference():
    unique = np.unique(groups)
    indicator = np.column_stack([groups == group for group in unique])
    full = np.column_stack((x[:, :-1], indicator))
    fe, errors, _ = ols(full, y)
    sizes = indicator.sum(0)
    transformed = x - indicator @ ((indicator.T @ x)/sizes[:, None]) + x.mean(0)
    _, _, bread = ols(transformed, y)
    df = n-full.shape[1]
    fixed = np.r_[fe[:k-1], np.average(fe[k-1:], weights=sizes)]
    score_sums = clustered(transformed*errors[:, None], groups)
    fe_cluster = hc(score_sums, bread, len(unique)/(len(unique)-1)*(n-1)/(n-k))
    areg_cluster = hc(score_sums, bread, len(unique)/(len(unique)-1)*(n-1)/df)
    sse = residuals @ residuals
    sums = indicator.T @ residuals
    lm = n*n/(2*(sizes @ sizes-n))*max(0., (sums@sums)/sse-1)**2
    return {"fixed": regression(fixed, bread * (errors@errors)/df, y, errors, df),
            "feCluster": regression(fixed, fe_cluster, y, errors, len(unique)-1),
            "aregCluster": regression(fixed, areg_cluster, y, errors, len(unique)-1),
            "lm": lm, "lm_p": stats.chi2.sf(lm, 1)/2 if lm > 0 else 1}


def hac(lag):
    meat = scores.T @ scores
    for offset in range(1, lag+1):
        cross = scores[offset:].T @ scores[:-offset]
        meat += (1-offset/(lag+1))*(cross+cross.T)
    return regression(b, n/(n-k)*bread@meat@bread, y, residuals, n-k)



def additional_panel():
    sizes = np.array([3, 4, 5, 3, 4, 5, 4])
    ids = np.repeat(np.arange(1, len(sizes) + 1), sizes)
    time = np.concatenate([np.arange(1, size + 1) for size in sizes])
    instrumental = (ids % 3) * 4 + time * .7 + (ids * time) % 5
    y = ids * 15 + 2.6 * instrumental + 1.6 * np.sin(ids * time)
    np.savetxt(FIXTURES / "synthetic-panel.csv", np.column_stack([ids, time, instrumental, y]),
               delimiter=",", header="id,time,x,y", comments="", fmt=["%d", "%d", "%.17g", "%.17g"])
    x = np.column_stack([instrumental, np.ones(len(y))])
    g = np.column_stack([ids == i for i in np.unique(ids)])
    pooled, pooled_residuals, _ = ols(x, y)
    y_bar, x_bar = (g.T@y)/sizes, ((g.T@x).T/sizes).T
    center_x = x-g@x_bar+x.mean(0)
    within, e, bread_within = ols(center_x, y-g@y_bar+y.mean())
    sigma_e2 = e@e/(len(y)-len(sizes)-1)
    _, be, _ = ols(x_bar, y_bar)
    sigma_u2 = max(0, be@be/(len(sizes)-2) - sigma_e2*np.mean(1/sizes))
    theta = 1 - np.sqrt(sigma_e2/(sizes*sigma_u2+sigma_e2))
    rx = x - g@(theta[:, None]*x_bar)
    ry = y - g@(theta*y_bar)
    re, re_error, re_bread = ols(rx, ry)
    re_cov = re_bread*(re_error@re_error)/(len(y)-2)
    difference = within[0]-re[0]
    hausman = difference ** 2 / (sigma_e2*bread_within[0,0]-re_cov[0,0])
    lm = len(y)**2/(2*(sizes@sizes-len(y)))*(max(0, np.sum((g.T@pooled_residuals)**2)/(pooled_residuals@pooled_residuals)-1))**2
    assert hausman > 0 and lm > 0
    return {"hausman": [hausman, stats.chi2.sf(hausman, 1)], "lm": [lm, stats.chi2.sf(lm, 1)/2], "n": len(y),
            "xtsum": [y.mean(), y.std(ddof=1), y_bar.std(ddof=1), (y-g@y_bar+y.mean()).std(ddof=1)], "sigmaU": np.sqrt(sigma_u2)}

reference = {
    "shape": list(data.shape), "mean": y.mean(), "sd": y.std(ddof=1),
    "groups": [{"mean": y[groups == g].mean(), "sum": y[groups == g].sum(),
                "sd": y[groups == g].std(ddof=1)} for g in np.unique(groups)],
    "pairwise": [pairwise(y, lag), pairwise(y, lead), pairwise(lag, lead)],
    "listwise": [pairwise(y[1:-1], lag[1:-1]), pairwise(y[1:-1], lead[1:-1]), pairwise(lag, lead)],
    "lag": nan_list(lag), "lead": nan_list(lead), "difference": nan_list(differences), "difference2": nan_list(diff2),
    "panelLag": nan_list(panel_lag),
    "ols": regression(b, classic, y, residuals, n-k),
    "robust": regression(b, hc(scores, bread, n/(n-k)), y, residuals, n-k),
    "cluster": regression(b, hc(clustered(scores, groups), bread, 5/4*(n-1)/(n-k)), y, residuals, 4),
    "prediction": fitted.tolist(), "residuals": residuals.tolist(),
    "stdp": np.sqrt(np.einsum("ij,jk,ik->i", x, classic, x)).tolist(),
    "hettest": [[normal, stats.chi2.sf(normal, 1)], [iid, stats.chi2.sf(iid, 1)], [fstat, stats.f.sf(fstat, 1, n-2)]],
    "vif": np.diag(np.linalg.inv(np.corrcoef(x[:, :2], rowvar=False))).tolist(),
    "normalTails": [[z, 2*stats.norm.sf(z)] for z in [1., 9., 15., 34., 37.]],
    "fisher": stats.fisher_exact([[1, 9], [11, 3]]).pvalue,
    "ttest": list(stats.ttest_1samp(y, 0)[:2]),
    "logit": binary("logit"), "probit": binary("probit"),
    "separated": linprog(np.zeros(k), A_ub=-(2*(y>=0)-1)[:, None]*(x/[10000,10000,1]),
                         b_ub=-np.ones(n), bounds=[(None,None)]*k, method="highs").success,
    "iv": iv_reference(x, np.column_stack((data[:, 3], services, np.ones(n))), y, groups),
    "panel": panel_reference(), "hac": hac(2), "syntheticPanel": additional_panel(),
    "rank": {"z": (stats.mannwhitneyu([0, 1, 2, 2], [2, 5, 6, 9], method="asymptotic", use_continuity=False).statistic-8) /
                   np.sqrt(4*4/12*(9-24/56)),
             "p": stats.mannwhitneyu([0, 1, 2, 2], [2, 5, 6, 9], method="asymptotic", use_continuity=False).pvalue,
             "u": stats.mannwhitneyu([0, 1, 2, 2], [2, 5, 6, 9], method="asymptotic", use_continuity=False).statistic},
    "anova": list(stats.f_oneway([0, 1, 2, 2], [2, 5, 6, 9])),
    "paired": list(stats.ttest_rel([2, 4, 5], [1, 2, 7])[:2]),
    "unequal": list(stats.ttest_ind([2, 4, 5, 8], [1, 2, 7, 10], equal_var=False)[:2]),
}

(FIXTURES / "indonesia-reference.json").write_text(json.dumps(reference, indent=2, allow_nan=False) + "\n")
