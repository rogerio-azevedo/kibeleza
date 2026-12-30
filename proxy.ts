import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";

const AUTH_COOKIE_PREFIX = "kibeleza";

/**
 * Next.js 16 Proxy: faz apenas triagem rápida por presença de cookie de sessão.
 * A validação real de sessão persistida, superadmin global, vínculo de tenant e permissões
 * acontece sempre no servidor (Server Components, Server Actions e Route Handlers).
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const hasSessionCookie = Boolean(
    getSessionCookie(request, { cookiePrefix: AUTH_COOKIE_PREFIX }),
  );

  const isProtectedPath =
    pathname.startsWith("/app") || pathname.startsWith("/admin");

  if (isProtectedPath && !hasSessionCookie) {
    const loginUrl = new URL("/entrar", request.url);
    const target = `${pathname}${search}`;
    if (target && target !== "/app") {
      loginUrl.searchParams.set("retorno", target);
    }
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/app/:path*", "/admin/:path*"],
};
