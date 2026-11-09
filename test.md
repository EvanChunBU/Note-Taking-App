# MA581 — Probability Review

## 1. Expected Value

The **expected value** of a random variable represents its theoretical mean.

For a discrete random variable:

$$
E[X] = \sum_x xP(X=x)
$$

For a continuous random variable:

$$
E[X] = \int_{-\infty}^{\infty} xf(x)\,dx
$$

## 2. Important Distributions

| Distribution | Expected Value | Variance |
|---|---|---|
| Binomial | $np$ | $np(1-p)$ |
| Poisson | $\lambda$ | $\lambda$ |
| Exponential | $1/\lambda$ | $1/\lambda^2$ |

## 3. Example Problem

Suppose $X$ follows a binomial distribution:

$$
X \sim \operatorname{Bin}(10, 0.3)
$$

Then:

$$
E[X] = 10(0.3) = 3
$$

**Answer: 3**
