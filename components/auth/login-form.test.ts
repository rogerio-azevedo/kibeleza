import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/actions/auth", () => ({
  loginAction: vi.fn(),
}));

import { LoginForm } from "./login-form";

describe("Formulário de login", () => {
  it("começa com a senha oculta e fornece um botão acessível que não envia o formulário", () => {
    const html = renderToStaticMarkup(createElement(LoginForm, {}));
    const password = html.match(/<input[^>]*name="password"[^>]*>/)?.[0];
    const toggle = html.match(/<button[^>]*aria-label="Mostrar senha"[^>]*>/)?.[0];

    expect(password).toBeDefined();
    expect(password).toContain('type="password"');
    expect(password).toContain('autoComplete="current-password"');
    expect(password).not.toContain('value=');
    expect(toggle).toBeDefined();
    expect(toggle).toContain('type="button"');
    const passwordId = password?.match(/id="([^"]+)"/)?.[1];
    expect(passwordId).toBeDefined();
    expect(toggle).toContain(`aria-controls="${passwordId}"`);
  });

  it("mantém o campo de e-mail e a ação de entrar compatíveis com preenchimento automático", () => {
    const html = renderToStaticMarkup(
      createElement(LoginForm, { returnPath: "/app" }),
    );
    const email = html.match(/<input[^>]*name="email"[^>]*>/)?.[0];

    expect(email).toBeDefined();
    expect(email).toContain('type="email"');
    expect(email).toContain('autoComplete="email"');
    expect(email).toContain('value=""');
    expect(html).toMatch(/<input[^>]*name="retorno"[^>]*value="\/app"/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>/);
  });
});
