import {describe, expect, it} from "vitest";
import {buildAddDomainRoutePayload} from "../../src/capabilities/dns-routing.js";

describe("buildAddDomainRoutePayload", () => {
    it("собирает object-group fqdn + dns-proxy route в форме, подтверждённой вживую через перехват XHR веб-интерфейса", () => {
        const payload = buildAddDomainRoutePayload({
            name: "domain-list3",
            description: "Example group",
            domains: ["app.example.org", "api.example.org"],
            target: "Wireguard1",
        });

        expect(payload).toEqual({
            "object-group": {
                fqdn: {
                    "domain-list3": {
                        description: "Example group",
                        include: [{address: "app.example.org"}, {address: "api.example.org"}],
                    },
                },
            },
            "dns-proxy": {
                route: {group: "domain-list3", gateway: "", auto: true, reject: false, interface: "Wireguard1"},
            },
        });
    });
});
